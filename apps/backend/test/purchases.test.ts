import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import type { PurchasePermitV1 } from '../../../packages/shared-types/purchase-permit.ts';
import { createEventRegistration, type EventRegistrationIssuer } from '../src/event-registration.ts';
import { loadPurchaseApiConfig, managedPurchaseDatabasePath } from '../src/purchase-relay-config.ts';
import { createPurchaseRelay } from '../src/purchase-relay.ts';
import { prepareBlockchainServices } from '../src/blockchain-services.ts';
import { purchaseDeployment } from '../src/purchase-route.ts';
import { relayVerificationKey } from '../src/purchase-relay-key.ts';
import { purchaseFixture } from './support/purchase-fixture.ts';
import { finalizedBlock, fixtureSigningKey, fixtureTime, permit, route } from './support/relay-fixture.ts';

const source = { sourceNetwork: 'undeployed1' as const, sourceGenesisHash: route.sourceGenesisHash,
  sourceContractAddress: route.sourceContractAddress };
const alternateSource = { ...source, sourceContractAddress: '88'.repeat(32) };
const signingKey = generateKeyPairSync('ed25519').privateKey;
const managedRoute = { ...route, destinationGenesisHash: 'a1'.repeat(32), destinationPolicyId: 'a2'.repeat(28) };
const config = { source, route: managedRoute, signingKey, ttlMs: 100 };
const verificationKey = relayVerificationKey(signingKey);
const studentEligibility = { deployment: purchaseDeployment(source), domains: ['students.example.test'], emailKey: randomBytes(32) };

function chain(id: string, tiers: readonly { id: string; studentOnly: boolean }[]) {
  let eventRegistered = false;
  const observed = new Map<string, boolean>();
  const submitted: string[] = [];
  return {
    submitted,
    issuer: {
      async inspect(eventId: string) {
        assert.equal(eventId, id);
        return { block: finalizedBlock, eventRegistered, tiers: observed };
      },
      async submit(eventId: string, tier?: { id: string; studentOnly: boolean }) {
        assert.equal(eventId, id);
        if (tier) {
          assert.ok(tiers.some((item) => item.id === tier.id && item.studentOnly === tier.studentOnly));
          observed.set(tier.id, tier.studentOnly);
        } else eventRegistered = true;
        submitted.push(tier?.id ?? 'event');
        return (submitted.length + 1).toString(16).padStart(64, '0');
      },
    } satisfies EventRegistrationIssuer,
  };
}

test('registration requires ownership, derives the source, freezes sale settings and leaves catalog visibility separate', async () => {
  const f = await purchaseFixture({ studentEligibility, purchases: () => ({ source }) });
  try {
    const owner = await f.signIn('owner@example.test');
    const outsider = await f.signIn('staff@example.test');
    const event = await f.createEvent(owner);
    const path = `/events/${event.id}`;
    const registrationPath = `${path}/chain-registration`;
    assert.equal((await f.request('GET', registrationPath, outsider)).status, 404);
    assert.equal((await f.request('POST', registrationPath, outsider, {})).status, 404);
    assert.equal((await f.request('POST', registrationPath, owner, { contractAddress: alternateSource.sourceContractAddress })).status, 400);
    assert.equal((await f.request('POST', registrationPath, owner, {}, 'https://other.example')).data.error?.code, 'ORIGIN_FORBIDDEN');
    assert.equal((await f.request('POST', registrationPath, { ...owner, csrf: '' }, {})).data.error?.code, 'CSRF_INVALID');
    const first = await f.request('POST', registrationPath, owner, {});
    assert.equal(first.status, 202);
    assert.equal(first.data.state, 'pending');
    assert.deepEqual((await f.request('POST', registrationPath, owner, {})).data, first.data);
    const own = await f.request<{ account: { id: string } }>('GET', '/auth/me', owner);
    assert.throws(() => createEventRegistration(f.db, alternateSource).request(event.id, own.data.account.id),
      { code: 'REGISTRATION_SOURCE_CONFLICT' });
    assert.equal((await f.request('DELETE', path, owner)).data.error?.code, 'EVENT_SETTINGS_FROZEN');
    assert.equal((await f.request('PATCH', path, owner, { resaleCapBps: 13000 })).data.error?.code, 'EVENT_SETTINGS_FROZEN');
    assert.equal((await f.request('PATCH', path, owner, {
      tiers: [{ id: event.tiers[0].id, name: 'Changed', priceLovelace: 10, supply: 100, studentOnly: false }],
    })).data.error?.code, 'EVENT_SETTINGS_FROZEN');
    assert.equal((await f.request('PATCH', path, owner, { title: 'New title' })).data.error?.code, 'EVENT_SETTINGS_FROZEN');
    assert.equal((await f.request('PATCH', path, owner, { visibility: 'listed' })).status, 200);
    const listed = await f.request<{ visibility: string; chainStatus: string }>('GET', path);
    assert.equal(listed.data.visibility, 'listed');
    assert.equal(listed.data.chainStatus, 'pending');
    const readiness = await f.request<{ purchaseReady: boolean }>('GET',
      `${path}/tiers/${event.tiers[0].id}/purchase-readiness`, outsider);
    assert.equal(readiness.data.purchaseReady, false);
  } finally { await f.close(); }
});

test('operator reconciles an ambiguous submission without resubmitting and records tier evidence', async () => {
  const f = await purchaseFixture({ studentEligibility, purchases: () => ({ source }) });
  try {
    const owner = await f.signIn('owner@example.test');
    const event = await f.createEvent(owner);
    const registration = createEventRegistration(f.db, source);
    const path = `/events/${event.id}/chain-registration`;
    const current = chain(event.id, event.tiers);
    await assert.rejects(registration.register(event.id, current.issuer), { code: 'REGISTRATION_NOT_REQUESTED' });
    await f.request('POST', path, owner, {});
    const result = await registration.register(event.id, {
      ...current.issuer,
      async submit(id, tier) {
        await current.issuer.submit(id, tier);
        throw new Error('Lost acknowledgement');
      },
    });
    assert.equal(result.state, 'unavailable');
    assert.deepEqual(current.submitted, ['event']);
    const done = await registration.register(event.id, current.issuer);
    assert.equal(done.state, 'registered');
    assert.deepEqual(done.finalizedBlock, finalizedBlock);
    assert.equal(done.steps.find((step) => step.tierId === null)?.txId, null);
    assert.equal(done.steps.filter((step) => step.txId).length, 2);
    assert.equal(current.submitted.filter((op) => op === 'event').length, 1);
    assert.deepEqual(await registration.register(event.id, current.issuer), done);

    const other = await f.createEvent(owner);
    await f.request('POST', `/events/${other.id}/chain-registration`, owner, {});
    const conflict = await registration.register(other.id, {
      async inspect() {
        return { block: finalizedBlock, eventRegistered: true, tiers: new Map([[other.tiers[0].id, false]]) };
      },
      async submit() { throw new Error('Should never submit conflicting tier'); },
    });
    assert.equal(conflict.state, 'conflict');
  } finally { await f.close(); }
});

test('authenticated API enforces event, tier, source, lifecycle and persistent authorization recovery', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'portkey-b53-unit-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const authKey = randomBytes(32);
  const path = join(directory, 'backend.sqlite');
  let now = fixtureTime;
  let confirmed: PurchasePermitV1 | undefined;
  let offline = false;
  let block = finalizedBlock;
  const options: Parameters<typeof purchaseFixture>[0] = {
    authKey, path, studentEligibility, now: () => now,
    purchases: (db) => ({ source, relay: createPurchaseRelay({
      db, ...config, now: () => now,
      readFinalizedPermit: async () => {
        if (offline) throw new Error('Indexer offline');
        return { permit: confirmed, block };
      },
    }) }),
  };
  const f = await purchaseFixture(options);
  let saved;
  try {
    const owner = await f.signIn('owner@example.test');
    const buyer = await f.signIn('buyer@example.test');
    const event = await f.createEvent(owner);
    const eventPath = `/events/${event.id}`;
    const studentTier = event.tiers[0].id;
    const offer = `${eventPath}/tiers/${studentTier}`;
    const address = `${offer}/purchase-authorizations`;
    const recovery = `${address}/${permit.permitId}`;
    const body = { permitId: permit.permitId };
    await f.request('PATCH', eventPath, owner, { visibility: 'listed' });
    assert.equal((await f.request('GET', `${offer}/purchase-readiness`)).status, 401);
    assert.equal((await f.request('POST', address, undefined, body)).status, 401);
    assert.equal((await f.request('GET', recovery)).status, 401);
    assert.equal((await f.request('POST', address, { ...buyer, csrf: 'wrong' }, body)).data.error?.code, 'CSRF_INVALID');
    assert.equal((await f.request('POST', address, buyer, body, 'https://other.example')).data.error?.code, 'ORIGIN_FORBIDDEN');
    assert.equal((await f.request('POST', address, buyer, { ...body, quantity: 2 })).status, 400);
    assert.equal((await f.request('POST', address, buyer, { permitId: 'bad' })).status, 400);
    assert.equal((await f.request('GET', `${address}/bad`, buyer)).status, 400);
    assert.equal((await f.request('GET', `/events/${randomUUID()}/tiers/${studentTier}/purchase-readiness`, buyer)).data.error?.code, 'EVENT_NOT_FOUND');
    assert.equal((await f.request('GET', `${eventPath}/tiers/${randomUUID()}/purchase-readiness`, buyer)).data.error?.code, 'TIER_NOT_FOUND');
    assert.equal((await f.request('POST', address, buyer, body)).data.error?.code, 'REGISTRATION_NOT_READY');

    await f.request('POST', `${eventPath}/chain-registration`, owner, {});
    const issuer = chain(event.id, event.tiers).issuer;
    const registration = createEventRegistration(f.db, source);
    assert.equal((await registration.register(event.id, issuer)).state, 'registered');
    assert.deepEqual((await f.request('POST', address, buyer, body)).data, { state: 'unavailable', code: 'ROUTE_NOT_PINNED' });
    const goodPin = { ...managedRoute, verificationKey };
    for (const fixturePin of [{ ...goodPin, destinationPolicyId: route.destinationPolicyId },
      { ...goodPin, verificationKey: relayVerificationKey(fixtureSigningKey()) }]) {
      assert.throws(() => registration.pinRoute(event.id, fixturePin), { code: 'FIXTURE_PURCHASE_ROUTE' });
    }
    registration.pinRoute(event.id, goodPin);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM purchase_relay_events').get()?.n, 1);
    assert.throws(() => registration.pinRoute(event.id, { ...goodPin, destinationPolicyId: 'ab'.repeat(28) }), { code: 'ROUTE_CONFLICT' });
    assert.equal((await f.request('PATCH', eventPath, owner, { venue: 'Another venue' })).data.error?.code, 'EVENT_SETTINGS_FROZEN');
    assert.equal((await f.request('PATCH', eventPath, owner, {
      tiers: [{ id: studentTier, name: 'Changed', priceLovelace: 10, supply: 100, studentOnly: false }],
    })).data.error?.code, 'EVENT_SETTINGS_FROZEN');
    const general = `${eventPath}/tiers/${event.tiers[1].id}/purchase-authorizations`;
    assert.equal((await f.request('POST', general, buyer, body)).data.error?.code, 'TIER_NOT_STUDENT_ONLY');
    assert.deepEqual((await f.request('POST', address, buyer, body)).data, { state: 'pending', code: 'PERMIT_NOT_FINALIZED' });

    const authoritative = { ...permit, eventId: event.id, tierId: studentTier, buyerPaymentKeyHash: 'a3'.repeat(28) };
    confirmed = { ...authoritative, buyerPaymentKeyHash: permit.buyerPaymentKeyHash };
    assert.equal((await f.request('POST', address, buyer, body)).data.error?.code, 'FIXTURE_PURCHASE_INPUT');
    for (const override of [{ eventId: randomUUID() }, { tierId: event.tiers[1].id }, { quantity: 2 as 1 }, alternateSource]) {
      confirmed = { ...authoritative, ...override };
      const denied = await f.request('POST', address, buyer, body);
      assert.equal(denied.data.error?.code, 'PERMIT_MISMATCH');
    }
    confirmed = authoritative;
    block = { ...finalizedBlock, height: finalizedBlock.height - 1 };
    assert.deepEqual((await f.request('POST', address, buyer, body)).data, { state: 'unavailable', code: 'MIDNIGHT_UNAVAILABLE' });
    block = finalizedBlock;
    const notIssued = await f.request('GET', recovery, buyer);
    assert.equal(notIssued.status, 202);
    assert.equal(notIssued.data.code, 'AUTHORIZATION_NOT_ISSUED');
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM purchase_relay_authorizations').get()?.n, 0);
    const [one, two] = await Promise.all([
      f.request('POST', address, buyer, body), f.request('POST', address, buyer, body),
    ]);
    assert.equal(one.status, 200);
    assert.equal(one.data.state, 'authorized');
    assert.deepEqual(two.data, one.data);
    assert.deepEqual((await f.request('GET', recovery, buyer)).data, one.data);
    offline = true;
    const unavailable = await f.request('GET', recovery, buyer);
    assert.equal(unavailable.status, 503);
    assert.deepEqual(unavailable.data, { state: 'unavailable', code: 'MIDNIGHT_UNAVAILABLE' });
    offline = false;
    assert.ok(!JSON.stringify(f.logs).includes(permit.permitId));
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM purchase_relay_authorizations').get()?.n, 1);
    saved = { buyer, recovery, address, body, signed: one.data };
  } finally { await f.close(); }
  const reopened = await purchaseFixture(options);
  try {
    assert.deepEqual((await reopened.request('GET', saved.recovery, saved.buyer)).data, saved.signed);
    now += 100;
    offline = true;
    const expired = await reopened.request('POST', saved.address, saved.buyer, saved.body);
    assert.equal(expired.status, 410);
    assert.deepEqual(expired.data, { state: 'expired', code: 'AUTHORIZATION_EXPIRED' });
    assert.equal((await reopened.request('GET', saved.recovery, saved.buyer)).status, 410);
    assert.equal(reopened.db.prepare('SELECT count(*) AS n FROM purchase_relay_authorizations').get()?.n, 1);
  } finally { await reopened.close(); }
  const differentRoute = await purchaseFixture({
    ...options,
    purchases: (db) => ({ source, relay: createPurchaseRelay({
      db, ...config, route: { ...managedRoute, destinationPolicyId: 'ab'.repeat(28) }, now: () => now,
      readFinalizedPermit: async () => ({ permit: confirmed, block }),
    }) }),
  });
  try {
    const denied = await differentRoute.request('GET', saved.recovery, saved.buyer);
    assert.equal(denied.status, 503);
    assert.deepEqual(denied.data, { state: 'unavailable', code: 'ROUTE_MISMATCH' });
    assert.equal(differentRoute.db.prepare('SELECT count(*) AS n FROM purchase_relay_authorizations').get()?.n, 1);
  } finally { await differentRoute.close(); }
});

test('missing Cardano configuration leaves a registered event unavailable for authorizations', async () => {
  const configured = loadPurchaseApiConfig({
    PORTKEY_RELAY_SOURCE_NETWORK: source.sourceNetwork, PORTKEY_RELAY_SOURCE_GENESIS_HASH: source.sourceGenesisHash,
    PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS: source.sourceContractAddress, PORTKEY_RELAY_DESTINATION_GENESIS_HASH: route.destinationGenesisHash,
  });
  assert.deepEqual(configured.source, source);
  assert.equal(configured.relay, undefined);
  const f = await purchaseFixture({ studentEligibility, purchases: () => ({ source }) });
  try {
    const owner = await f.signIn('owner@example.test');
    const event = await f.createEvent(owner);
    const path = `/events/${event.id}`;
    await f.request('PATCH', path, owner, { visibility: 'listed' });
    await f.request('POST', `${path}/chain-registration`, owner, {});
    await createEventRegistration(f.db, source).register(event.id, chain(event.id, event.tiers).issuer);
    const denied = await f.request('POST', `${path}/tiers/${event.tiers[0].id}/purchase-authorizations`, owner,
      { permitId: permit.permitId });
    assert.equal(denied.status, 503);
    assert.deepEqual(denied.data, { state: 'unavailable', code: 'PURCHASES_DISABLED' });
  } finally { await f.close(); }
});

test('managed configuration shares the database and optional chain failure preserves login and event management', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'portkey-purchase-outage-'));
  const path = join(directory, 'backend.sqlite');
  const authKey = randomBytes(32);
  assert.equal(managedPurchaseDatabasePath({ DATABASE_PATH: path, PORTKEY_RELAY_DB_PATH: path }), path);
  assert.throws(() => managedPurchaseDatabasePath({ DATABASE_PATH: path, PORTKEY_RELAY_DB_PATH: path + '.other' }), /same DATABASE_PATH/);
  const logs: string[] = [];
  let close: (() => Promise<void>) | undefined;
  const f = await purchaseFixture({
    path, authKey,
    async purchases(db) {
      const chain = await prepareBlockchainServices(db, {
        databasePath: path, authKey,
        student: { ...studentEligibility, address: source.sourceContractAddress, issuerSecret: randomBytes(32) },
      }, {
        PORTKEY_RELAY_SOURCE_NETWORK: source.sourceNetwork,
        PORTKEY_RELAY_SOURCE_GENESIS_HASH: source.sourceGenesisHash,
        PORTKEY_RELAY_SOURCE_CONTRACT_ADDRESS: source.sourceContractAddress,
        PORTKEY_RELAY_DESTINATION_GENESIS_HASH: managedRoute.destinationGenesisHash,
        PORTKEY_RELAY_DESTINATION_POLICY_ID: managedRoute.destinationPolicyId,
        PORTKEY_RELAY_SIGNING_KEY_FILE: join(directory, 'unavailable.pem'),
        PORTKEY_PURCHASE_VERIFICATION_KEY: verificationKey,
      }, (event) => logs.push(event));
      close = chain.close;
      assert.equal(chain.studentEligibility?.deployment, studentEligibility.deployment);
      return chain.purchases;
    },
  });
  try {
    const owner = await f.signIn('owner@example.test');
    const event = await f.createEvent(owner);
    const eventPath = `/events/${event.id}`;
    assert.equal((await f.request('PATCH', eventPath, owner, { visibility: 'listed' })).status, 200);
    assert.deepEqual(logs, ['purchase_relay_unavailable']);
    assert.equal((await f.request('POST', `${eventPath}/chain-registration`, owner, {})).status, 202);
  } finally {
    await close?.();
    await f.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a B4-pinned credential database cannot queue registration for a different B5.1 deployment', async () => {
  const fixture = await purchaseFixture({
    studentEligibility: { ...studentEligibility, deployment: purchaseDeployment(alternateSource) },
    purchases: () => ({ source }),
  });
  try {
    const owner = await fixture.signIn('owner@example.test');
    const event = await fixture.createEvent(owner);
    const denied = await fixture.request('POST', `/events/${event.id}/chain-registration`, owner, {});
    assert.equal(denied.data.error?.code, 'CREDENTIAL_DEPLOYMENT_MISMATCH');
    assert.equal(fixture.db.prepare('SELECT count(*) AS n FROM event_midnight_registrations').get()?.n, 0);
  } finally {
    await fixture.close();
  }
});
