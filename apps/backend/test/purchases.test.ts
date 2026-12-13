import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import type { PurchasePermitV1 } from '../../../packages/shared-types/purchase-permit.ts';
import type { CardanoWalletChallenge } from '../../../packages/shared-types/wallet-signature.ts';
import { createEventRegistration, type EventRegistrationIssuer } from '../src/event-registration.ts';
import { loadPurchaseApiConfig, managedPurchaseDatabasePath } from '../src/purchase-relay-config.ts';
import { createPurchaseRelay } from '../src/purchase-relay.ts';
import { prepareBlockchainServices } from '../src/blockchain-services.ts';
import { purchaseDeployment } from '../src/purchase-route.ts';
import { relayVerificationKey } from '../src/purchase-relay-key.ts';
import { transaction } from '../src/db.ts';
import { hashToken } from '../src/auth.ts';
import { createWalletChallenges } from '../src/wallet-challenges.ts';
import { origin, purchaseFixture } from './support/purchase-fixture.ts';
import { syntheticWallet } from './support/wallet-proof-fixture.ts';
import { finalizedBlock, fixtureSigningKey, fixtureTime, permit, route } from './support/relay-fixture.ts';

const source = { sourceNetwork: 'undeployed1' as const, sourceGenesisHash: route.sourceGenesisHash,
  sourceContractAddress: route.sourceContractAddress };
const alternateSource = { ...source, sourceContractAddress: '88'.repeat(32) };
const signingKey = generateKeyPairSync('ed25519').privateKey;
const managedRoute = { ...route, destinationGenesisHash: 'a1'.repeat(32), destinationPolicyId: 'a2'.repeat(28) };
const config = { source, route: managedRoute, signingKey, ttlMs: 100 };
const verificationKey = relayVerificationKey(signingKey);
const wallet = syntheticWallet('B7.1b buyer');
const otherWallet = syntheticWallet('B7.1b other buyer');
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
    const draft = await f.request<{ settingsFrozen: boolean }>('PATCH', path, owner, { visibility: 'draft' });
    assert.equal(draft.data.settingsFrozen, true);
    for (const change of [{ doorsNote: 'New time' }, { poster: '/posters/mora.jpg' }]) {
      assert.equal((await f.request('PATCH', path, owner, change)).data.error?.code, 'EVENT_SETTINGS_FROZEN');
    }
    assert.equal((await f.request('DELETE', path, owner)).data.error?.code, 'EVENT_SETTINGS_FROZEN');
  } finally { await f.close(); }
});

test('an underpriced tier cannot freeze a student event and the owner can correct it', async () => {
  const f = await purchaseFixture({ studentEligibility, purchases: () => ({ source }) });
  try {
    const owner = await f.signIn('owner@example.test');
    const event = await f.createEvent(owner);
    const path = `/events/${event.id}`;
    const update = (priceLovelace: number) => f.request('PATCH', path, owner, {
      tiers: [{ name: 'Student', priceLovelace, supply: 10, studentOnly: true }],
    });
    assert.equal((await update(1_999_999)).status, 200);
    assert.equal((await f.request('POST', path + '/chain-registration', owner, {})).data.error?.code, 'TIER_PRICE_TOO_LOW');
    assert.equal((await update(2_000_000)).status, 200);
    assert.equal((await f.request('POST', path + '/chain-registration', owner, {})).status, 202);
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
    const challengePath = `${address}/challenge`;
    const body = { permitId: permit.permitId, addressHex: wallet.addressHex };
    await f.request('PATCH', eventPath, owner, { visibility: 'listed' });
    assert.equal((await f.request('GET', `${offer}/purchase-readiness`)).status, 401);
    assert.equal((await f.request('POST', challengePath, undefined, body)).status, 401);
    assert.equal((await f.request('GET', recovery)).status, 401);
    assert.equal((await f.request('POST', address, buyer, { permitId: permit.permitId })).status, 400);
    assert.equal((await f.request('POST', challengePath, { ...buyer, csrf: 'wrong' }, body)).data.error?.code, 'CSRF_INVALID');
    assert.equal((await f.request('POST', challengePath, buyer, body, 'https://other.example')).data.error?.code, 'ORIGIN_FORBIDDEN');
    assert.equal((await f.request('POST', challengePath, buyer, { ...body, quantity: 2 })).status, 400);
    assert.equal((await f.request('POST', challengePath, buyer, { permitId: 'bad' })).status, 400);
    assert.equal((await f.request('GET', `${address}/bad`, buyer)).status, 400);
    assert.equal((await f.request('GET', `/events/${randomUUID()}/tiers/${studentTier}/purchase-readiness`, buyer)).data.error?.code, 'EVENT_NOT_FOUND');
    assert.equal((await f.request('GET', `${eventPath}/tiers/${randomUUID()}/purchase-readiness`, buyer)).data.error?.code, 'TIER_NOT_FOUND');
    assert.equal((await f.request('POST', challengePath, buyer, body)).data.error?.code, 'REGISTRATION_NOT_READY');

    await f.request('POST', `${eventPath}/chain-registration`, owner, {});
    const issuer = chain(event.id, event.tiers).issuer;
    const registration = createEventRegistration(f.db, source);
    assert.equal((await registration.register(event.id, issuer)).state, 'registered');
    assert.deepEqual((await f.request('POST', challengePath, buyer, body)).data, { state: 'unavailable', code: 'ROUTE_NOT_PINNED' });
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
    const general = `${eventPath}/tiers/${event.tiers[1].id}/purchase-authorizations/challenge`;
    assert.equal((await f.request('POST', general, buyer, body)).data.error?.code, 'TIER_NOT_STUDENT_ONLY');
    assert.deepEqual((await f.request('POST', challengePath, buyer, body)).data, { state: 'pending', code: 'PERMIT_NOT_FINALIZED' });

    const authoritative = { ...permit, eventId: event.id, tierId: studentTier, buyerPaymentKeyHash: wallet.paymentKeyHash };
    confirmed = { ...authoritative, buyerPaymentKeyHash: permit.buyerPaymentKeyHash };
    assert.equal((await f.request('POST', challengePath, buyer, body)).data.error?.code, 'FIXTURE_PURCHASE_INPUT');
    for (const override of [{ eventId: randomUUID() }, { tierId: event.tiers[1].id }, { quantity: 2 as 1 }, alternateSource]) {
      confirmed = { ...authoritative, ...override };
      const denied = await f.request('POST', challengePath, buyer, body);
      assert.equal(denied.data.error?.code, 'PERMIT_MISMATCH');
    }
    confirmed = authoritative;
    block = { ...finalizedBlock, height: finalizedBlock.height - 1 };
    assert.deepEqual((await f.request('POST', challengePath, buyer, body)).data, { state: 'unavailable', code: 'MIDNIGHT_UNAVAILABLE' });
    block = finalizedBlock;
    const notIssued = await f.request('GET', recovery, buyer);
    assert.equal(notIssued.status, 202);
    assert.equal(notIssued.data.code, 'AUTHORIZATION_NOT_ISSUED');
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM purchase_relay_authorizations').get()?.n, 0);
    const challenge = await f.request<CardanoWalletChallenge>('POST', challengePath, buyer, body);
    assert.equal(challenge.status, 200);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM purchase_relay_authorizations').get()?.n, 0);
    const proof = { permitId: permit.permitId, ...wallet.signChallenge(challenge.data) };
    const results = await Promise.all([
      f.request('POST', address, buyer, proof), f.request('POST', address, buyer, proof),
    ]);
    assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
    const one = results.find(({ status }) => status === 200)!;
    assert.equal(one.data.state, 'authorized');
    assert.equal(results.find(({ status }) => status === 409)?.data.error?.code, 'WALLET_CHALLENGE_REPLAYED');
    assert.deepEqual((await f.request('GET', recovery, buyer)).data, one.data);
    offline = true;
    const unavailable = await f.request('GET', recovery, buyer);
    assert.equal(unavailable.status, 503);
    assert.deepEqual(unavailable.data, { state: 'unavailable', code: 'MIDNIGHT_UNAVAILABLE' });
    offline = false;
    assert.ok(!JSON.stringify(f.logs).includes(permit.permitId));
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM purchase_relay_authorizations').get()?.n, 1);
    const retry = await f.request<CardanoWalletChallenge>('POST', challengePath, buyer, body);
    const expiryCheck = await f.request<CardanoWalletChallenge>('POST', challengePath, buyer, body);
    assert.equal(retry.status, 200);
    assert.equal(expiryCheck.status, 200);
    saved = { buyer, recovery, address, proof, signed: one.data,
      retry: { permitId: permit.permitId, ...wallet.signChallenge(retry.data) },
      expiryCheck: { permitId: permit.permitId, ...wallet.signChallenge(expiryCheck.data) } };
  } finally { await f.close(); }
  const reopened = await purchaseFixture(options);
  try {
    assert.deepEqual((await reopened.request('GET', saved.recovery, saved.buyer)).data, saved.signed);
    now += 50;
    assert.deepEqual((await reopened.request('POST', saved.address, saved.buyer, saved.retry)).data, saved.signed);
    assert.equal((await reopened.request('POST', saved.address, saved.buyer, saved.proof)).data.error?.code, 'WALLET_CHALLENGE_REPLAYED');
    now += 50;
    offline = true;
    const expired = await reopened.request('POST', saved.address, saved.buyer, saved.expiryCheck);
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

async function protectedPurchase(t: TestContext, dbFile?: string) {
  const state = { now: fixtureTime, reads: 0, beforeRead: async () => {} };
  const permits = new Map<string, PurchasePermitV1>();
  const authKey = randomBytes(32);
  const options: Parameters<typeof purchaseFixture>[0] = {
    studentEligibility, authKey, path: dbFile, now: () => state.now,
    purchases: (db) => ({ source, relay: createPurchaseRelay({
      db, ...config, ttlMs: 900_000, now: () => state.now,
      async readFinalizedPermit(id) {
        state.reads++;
        await state.beforeRead();
        return { permit: permits.get(id), block: finalizedBlock };
      },
    }) }),
  };
  const app = await purchaseFixture(options);
  t.after(() => app.close());
  const owner = await app.signIn('owner@example.test');
  const buyer = await app.signIn('buyer@example.test');

  async function readyEvent() {
    const event = await app.createEvent(owner);
    const eventPath = `/events/${event.id}`;
    assert.equal((await app.request('PATCH', eventPath, owner, { visibility: 'listed' })).status, 200);
    assert.equal((await app.request('POST', `${eventPath}/chain-registration`, owner, {})).status, 202);
    const registration = createEventRegistration(app.db, source);
    assert.equal((await registration.register(event.id, chain(event.id, event.tiers).issuer)).state, 'registered');
    registration.pinRoute(event.id, { ...managedRoute, verificationKey });
    return event;
  }

  const { id: eventId, tiers: [{ id: tierId }, { id: generalId }] } = await readyEvent();
  const authoritative = { ...permit, eventId, tierId, buyerPaymentKeyHash: wallet.paymentKeyHash };
  permits.set(permit.permitId, authoritative);
  const path = `/events/${eventId}/tiers/${tierId}/purchase-authorizations`;
  const recovery = `${path}/${permit.permitId}`;
  const issueInput = { permitId: permit.permitId, addressHex: wallet.addressHex };

  async function issue(session = buyer) {
    const r = await app.request<CardanoWalletChallenge>('POST', `${path}/challenge`, session, issueInput);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  }
  const proof = (challenge: CardanoWalletChallenge) => ({ permitId: permit.permitId, ...wallet.signChallenge(challenge) });
  const post = (challenge: CardanoWalletChallenge) => app.request('POST', path, buyer, proof(challenge));
  const count = () => app.db.prepare('SELECT count(*) AS n FROM purchase_relay_authorizations').get()?.n;
  const challengeRow = (challenge: CardanoWalletChallenge) =>
    app.db.prepare('SELECT consumed_at, attempts_left FROM wallet_challenges WHERE id = ?').get(challenge.challengeId);
  return { app, state, permits, buyer, owner, path, recovery, issueInput, issue, proof, post, count, challengeRow,
    readyEvent, authoritative, generalId, options };
}

test('wallet consent binds exact finalized buyer, session, operation and purchase fields', async (t) => {
  const f = await protectedPurchase(t);
  const { app, buyer, path, issueInput } = f;
  const attacker = await app.signIn('attacker@example.test');
  f.state.now += 60_000;
  const secondBuyerSession = await app.signIn('buyer@example.test');
  assert.notEqual(buyer.cookie, secondBuyerSession.cookie);

  const wrongAddress = await app.request('POST', `${path}/challenge`, attacker, { ...issueInput, addressHex: otherWallet.addressHex });
  assert.equal(wrongAddress.data.error?.code, 'WALLET_ADDRESS_MISMATCH');
  assert.equal((await app.request('POST', `${path}/challenge`, buyer, { ...issueInput, addressHex: '61' + wallet.paymentKeyHash }))
    .data.error?.code, 'WALLET_ADDRESS_MISMATCH');
  assert.equal(app.db.prepare('SELECT count(*) AS n FROM wallet_challenges').get()?.n, 0);

  const challenge = await f.issue();
  const { addressHex, payloadHex, challengeId, expiresAtUnixMs } = challenge;
  const bytes = Buffer.from(payloadHex, 'hex');
  const decoded = JSON.parse(bytes.toString());
  const { buyerPaymentKeyHash, ...permitContext } = f.authoritative;
  assert.deepEqual(decoded, {
    domain: 'portkey:wallet-challenge', version: 1, purpose: 'purchase-authorization', nonce: challengeId,
    createdAtUnixMs: f.state.now, expiresAtUnixMs, addressHex, paymentKeyHash: buyerPaymentKeyHash,
    destinationGenesisHash: managedRoute.destinationGenesisHash,
    context: { ...permitContext, destinationPolicyId: managedRoute.destinationPolicyId, relayVerificationKey: verificationKey },
  });
  assert.equal(expiresAtUnixMs, f.state.now + 300_000);
  assert.match(challengeId, /^[0-9a-f]{64}$/);
  assert.ok(bytes.length > 28 && bytes.length <= 4096);
  assert.ok(!bytes.includes(Buffer.from('buyer@example.test')));
  assert.ok(!bytes.includes(Buffer.from(buyer.cookie.split('=')[1])));
  assert.deepEqual(app.db.prepare('SELECT payload FROM wallet_challenges WHERE id = ?').get(challengeId)?.payload,
    Uint8Array.from(bytes));
  const valid = f.proof(challenge);
  for (const session of [attacker, secondBuyerSession]) {
    assert.equal((await app.request('POST', path, session, valid)).data.error?.code, 'WALLET_CHALLENGE_INVALID');
  }
  // Anyone can request consent for the public address. The attacker's wallet cannot complete it.
  const attackChallenge = await f.issue(attacker);
  const attackProof = { permitId: permit.permitId, ...otherWallet.signChallenge(attackChallenge) };
  assert.equal((await app.request('POST', path, attacker, attackProof)).data.error?.code, 'WALLET_PROOF_INVALID');

  const buyerTokenHash = hashToken(buyer.cookie.split('=')[1]);
  const identity = { id: String(app.db.prepare('SELECT user_id FROM sessions WHERE token_hash = ?').get(buyerTokenHash)?.user_id),
    tokenHash: buyerTokenHash };
  const challenges = createWalletChallenges(app.db, () => f.state.now);
  const gateChallenge = transaction(app.db, () => challenges.issue(identity, {
    purpose: 'gate-session-activate', addressHex, paymentKeyHash: wallet.paymentKeyHash,
    destinationGenesisHash: managedRoute.destinationGenesisHash, context: { temporaryPublicKey: '1a'.repeat(32) },
  }));
  assert.equal((await app.request('POST', path, buyer, f.proof(gateChallenge))).data.error?.code, 'WALLET_CHALLENGE_INVALID');
  assert.equal(f.count(), 0);
  assert.equal(f.challengeRow(challenge)?.attempts_left, 5);
  assert.equal((await f.post(challenge)).status, 200);
  assert.equal(f.count(), 1);
  assert.ok(!JSON.stringify(app.logs).includes(valid.signature));
  assert.ok(!JSON.stringify(app.logs).includes(payloadHex));
});

test('bad request and wallet proofs fail before Midnight and leave authorization unissued', async (t) => {
  const f = await protectedPurchase(t);
  const { app, buyer, path } = f;
  const challenge = await f.issue();
  const valid = f.proof(challenge);
  const before = f.state.reads;
  assert.equal((await app.request('POST', path, { ...buyer, csrf: '' }, valid)).data.error?.code, 'CSRF_INVALID');
  assert.equal((await app.request('POST', path, buyer, valid, 'https://other.example')).data.error?.code, 'ORIGIN_FORBIDDEN');
  for (const body of [{ permitId: permit.permitId }, { ...valid, challengeId: 'bad' },
    { ...valid, signature: '0x01' }, { ...valid, signature: 'ff'.repeat(5121) }, { ...valid, key: 'ff'.repeat(513) }]) {
    assert.equal((await app.request('POST', path, buyer, body)).data.error?.code, 'INVALID_REQUEST');
  }
  assert.equal((await app.request('POST', path, buyer, { ...valid, key: 'ff'.repeat(20_000) })).status, 413);
  assert.equal((await app.request('POST', path, buyer, { ...valid, challengeId: randomBytes(32).toString('hex') }))
    .data.error?.code, 'WALLET_CHALLENGE_INVALID');
  const changedSignature = valid.signature.slice(0, -2) + (valid.signature.endsWith('ff') ? '00' : 'ff');
  const wrongPayload = f.proof({ ...challenge, payloadHex: challenge.payloadHex + '00' });
  const wrongKey = { ...valid, key: otherWallet.signChallenge(challenge).key };
  for (const bad of [{ ...valid, signature: changedSignature }, wrongPayload, wrongKey, wrongKey, wrongKey]) {
    assert.equal((await app.request('POST', path, buyer, bad)).data.error?.code, 'WALLET_PROOF_INVALID');
  }
  assert.equal((await f.post(challenge)).data.error?.code, 'WALLET_CHALLENGE_ATTEMPTS_EXHAUSTED');
  assert.equal(f.state.reads, before);
  assert.equal(f.challengeRow(challenge)?.consumed_at, null);
  assert.equal(f.challengeRow(challenge)?.attempts_left, 0);
  assert.equal(f.count(), 0);
});

test('a valid proof cannot authorize a changed permit, event, tier, buyer or route', async (t) => {
  const f = await protectedPurchase(t);
  const { app, buyer, path, authoritative, permits } = f;
  const challenge = await f.issue();
  const otherPermitId = '9a'.repeat(32);
  permits.set(otherPermitId, { ...authoritative, permitId: otherPermitId });
  const proof = f.proof(challenge);
  assert.equal((await app.request('POST', path, buyer, { ...proof, permitId: otherPermitId })).data.error?.code,
    'WALLET_CHALLENGE_INVALID');

  const otherEvent = await f.readyEvent();
  assert.equal((await app.request('POST',
    `/events/${otherEvent.id}/tiers/${otherEvent.tiers[0].id}/purchase-authorizations`, buyer, proof)).data.error?.code, 'PERMIT_MISMATCH');
  assert.equal((await app.request('POST', path.replace(authoritative.tierId, f.generalId), buyer, proof)).data.error?.code,
    'TIER_NOT_STUDENT_ONLY');
  permits.set(permit.permitId, { ...authoritative, buyerPaymentKeyHash: otherWallet.paymentKeyHash });
  assert.equal((await f.post(challenge)).data.error?.code, 'WALLET_CHALLENGE_INVALID');
  permits.set(permit.permitId, authoritative);

  // Simulate the persisted pin changing while the chain read is in flight.
  f.state.beforeRead = async () => {
    app.db.prepare('UPDATE purchase_relay_events SET destination_policy_id = ? WHERE event_id = ?')
      .run('bb'.repeat(28), authoritative.eventId);
  };
  assert.deepEqual((await f.post(challenge)).data, { state: 'unavailable', code: 'ROUTE_CONFLICT' });
  f.state.beforeRead = async () => {};
  app.db.prepare('UPDATE purchase_relay_events SET destination_policy_id = ? WHERE event_id = ?')
    .run(managedRoute.destinationPolicyId, authoritative.eventId);
  assert.equal(f.count(), 0);
  assert.equal(f.challengeRow(challenge)?.consumed_at, null);
  assert.equal((await f.post(challenge)).status, 200);
});

test('a challenge issued for a prior destination fails even if the new configuration matches its own pin', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'portkey-b71b-route-'));
  const file = join(directory, 'purchases.sqlite');
  const f = await protectedPurchase(t, file);
  t.after(() => rm(directory, { recursive: true, force: true }));
  const challenge = await f.issue();
  const alternateRoute = { ...managedRoute, destinationGenesisHash: 'ee'.repeat(32) };
  const updated = await purchaseFixture({ ...f.options, path: file, purchases: (db) => ({ source,
    relay: createPurchaseRelay({ db, ...config, route: alternateRoute, now: () => f.state.now,
      readFinalizedPermit: async () => ({ permit: f.authoritative, block: finalizedBlock }) }),
  }) });
  try {
    updated.db.prepare('UPDATE purchase_relay_events SET destination_genesis_hash = ? WHERE event_id = ?')
      .run(alternateRoute.destinationGenesisHash, f.authoritative.eventId);
    assert.equal((await updated.request('POST', f.path, f.buyer, f.proof(challenge))).data.error?.code, 'WALLET_CHALLENGE_INVALID');
    assert.equal(updated.db.prepare('SELECT count(*) AS n FROM purchase_relay_authorizations').get()?.n, 0);
  } finally { await updated.close(); }
});

test('Midnight failures and atomic write rollback preserve a challenge for retry', async (t) => {
  const f = await protectedPurchase(t);
  const challenge = await f.issue();
  f.state.beforeRead = async () => { throw new Error('Indexer unavailable'); };
  assert.deepEqual((await f.post(challenge)).data, { state: 'unavailable', code: 'MIDNIGHT_UNAVAILABLE' });
  f.state.beforeRead = async () => {};
  f.permits.delete(permit.permitId);
  assert.deepEqual((await f.post(challenge)).data, { state: 'pending', code: 'PERMIT_NOT_FINALIZED' });
  f.permits.set(permit.permitId, f.authoritative);
  f.app.db.exec(`
    CREATE TRIGGER fail_authorization BEFORE INSERT ON purchase_relay_authorizations
    BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END;
  `);
  assert.equal((await f.post(challenge)).status, 500);
  assert.equal(f.count(), 0);
  assert.equal(f.challengeRow(challenge)?.consumed_at, null);
  assert.equal(f.challengeRow(challenge)?.attempts_left, 5);
  f.app.db.exec(`
    DROP TRIGGER fail_authorization;
    CREATE TRIGGER fail_consumption BEFORE UPDATE OF consumed_at ON wallet_challenges
    BEGIN SELECT RAISE(ABORT, 'synthetic consumption failure'); END;
  `);
  assert.equal((await f.post(challenge)).status, 500);
  assert.equal(f.count(), 0);
  assert.equal(f.challengeRow(challenge)?.consumed_at, null);
  f.app.db.exec('DROP TRIGGER fail_consumption');
  await f.post(challenge); // Simulate losing the successful POST response.
  const recovery = await f.app.request('GET', f.recovery, f.buyer);
  assert.equal(recovery.status, 200);
  assert.equal(recovery.data.state, 'authorized');
  assert.equal(f.count(), 1);
  assert.equal(f.challengeRow(challenge)?.consumed_at, f.state.now);
});

function latch() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}

test('concurrent requests recheck consumption after Midnight and share one authorization across challenges', async (t) => {
  const f = await protectedPurchase(t);
  const one = await f.issue();
  const two = await f.issue();
  const arrived = latch();
  const release = latch();
  let waiting = 0;
  f.state.beforeRead = async () => {
    if (++waiting === 3) arrived.open();
    await release.wait;
  };
  const calls = [f.post(one), f.post(one), f.post(two)];
  try {
    await Promise.race([arrived.wait, ...calls.map(async (p) => assert.fail(`Submit returned early: ${(await p).status}`))]);
    assert.equal(f.count(), 0);
  } finally { release.open(); }
  const results = await Promise.all(calls);
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 200, 409]);
  const [first, second] = results.filter(({ status }) => status === 200);
  assert.deepEqual(first.data, second.data);
  assert.equal(f.count(), 1);
});

test('challenge and session expiration and logout are rechecked at commit', async (t) => {
  const f = await protectedPurchase(t);
  const { app, buyer, state } = f;
  const first = await f.issue();
  state.now = first.expiresAtUnixMs;
  assert.equal((await f.post(first)).data.error?.code, 'WALLET_CHALLENGE_EXPIRED');
  const second = await f.issue();
  assert.equal(f.challengeRow(first), undefined);
  state.beforeRead = async () => { state.now = second.expiresAtUnixMs; };
  assert.equal((await f.post(second)).data.error?.code, 'WALLET_CHALLENGE_EXPIRED');
  assert.equal(f.challengeRow(second)?.consumed_at, null);
  state.beforeRead = async () => {};
  const third = await f.issue();
  const tokenHash = hashToken(buyer.cookie.split('=')[1]);
  const expiry = Number(app.db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(tokenHash)?.expires_at);
  app.db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(state.now + 1, tokenHash);
  state.beforeRead = async () => { state.now++; };
  assert.equal((await f.post(third)).status, 401);
  assert.equal(f.challengeRow(third)?.consumed_at, null);
  app.db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(expiry, tokenHash);

  state.beforeRead = async () => {
    assert.equal((await app.request('POST', '/auth/logout', buyer)).status, 204);
  };
  assert.equal((await f.post(third)).status, 401);
  assert.equal(f.challengeRow(third), undefined);
  assert.equal(f.count(), 0);
});

test('persistent purchase quotas cap each operation and use the connected IP', async (t) => {
  const f = await protectedPurchase(t);
  const { app, buyer, path, issueInput } = f;
  for (let i = 0; i < 15; i++) await f.issue();
  const reads = f.state.reads;
  const limited = await app.request('POST', `${path}/challenge`, buyer, issueInput);
  assert.equal(limited.status, 429);
  assert.equal(limited.data.error?.code, 'PURCHASE_RATE_LIMITED');
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  assert.equal(f.state.reads, reads);
  for (let i = 0; i < 20; i++) {
    assert.equal((await app.request('POST', path, buyer, { permitId: permit.permitId })).status, 400);
  }
  assert.equal((await app.request('POST', path, buyer, { permitId: permit.permitId })).status, 429);
  assert.equal(f.state.reads, reads);

  for (let i = 0; i < 30; i++) {
    assert.equal((await app.request('GET', f.recovery, buyer)).status, 202);
  }
  assert.equal((await app.request('GET', f.recovery, buyer)).status, 429);
  assert.equal(f.state.reads, reads + 30);

  app.db.prepare("UPDATE rate_limits SET count = 120 WHERE bucket = 'purchase-challenge-ip'").run();
  const alternate = await app.signIn('another@example.test');
  const spoofed = await app.request('POST', `${path}/challenge`, alternate, issueInput, origin, { 'X-Forwarded-For': '203.0.113.7' });
  assert.equal(spoofed.status, 429);
  assert.equal(f.state.reads, reads + 30);
  f.state.now += 60_000;
  await f.issue();
});

test('wallet challenge storage caps outstanding rows and clears expired rows before issuing again', async (t) => {
  const f = await protectedPurchase(t);
  const challenge = await f.issue();
  f.app.db.prepare(`
    WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM n WHERE i < 9999)
    INSERT INTO wallet_challenges
      (id, session_hash, purpose, address_hex, payment_key_hash, payload, created_at, expires_at, attempts_left)
    SELECT printf('%064x', i), session_hash, purpose, address_hex, payment_key_hash, payload, created_at, expires_at, attempts_left
    FROM n CROSS JOIN wallet_challenges WHERE id = ?
  `).run(challenge.challengeId);
  const limited = await f.app.request('POST', `${f.path}/challenge`, f.buyer, f.issueInput);
  assert.equal(limited.status, 503);
  assert.equal(limited.data.error?.code, 'WALLET_CHALLENGE_CAPACITY');
  f.state.now = challenge.expiresAtUnixMs;
  await f.issue();
  assert.equal(f.app.db.prepare('SELECT count(*) AS n FROM wallet_challenges').get()?.n, 1);
  assert.equal(f.count(), 0);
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
    const denied = await f.request('POST', `${path}/tiers/${event.tiers[0].id}/purchase-authorizations/challenge`, owner,
      { permitId: permit.permitId, addressHex: wallet.addressHex });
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
