import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { serializeData } from '@meshsdk/core';
import { encodeEventRegistryDatum } from '../../../packages/sdk/cardano/datum.ts';
import type { EventRegistryData } from '../../../packages/shared-types/cardano.ts';
import type { EventRegistrationProgress } from '../../../packages/shared-types/event-registration.ts';
import type { CardanoWalletChallenge } from '../../../packages/shared-types/wallet-signature.ts';
import { CARDANO_PREPROD_GENESIS_HASH, derivePortkeyScript, loadCardanoConfig } from '../src/cardano/config.ts';
import { expectedRegistry } from '../src/cardano/registry-config.ts';
import type { CardanoServiceOptions } from '../src/cardano/routes.ts';
import { createPurchaseRelay } from '../src/purchase-relay.ts';
import { relayVerificationKey } from '../src/purchase-relay-key.ts';
import { purchaseDeployment } from '../src/purchase-route.ts';
import { purchaseFixture } from './support/purchase-fixture.ts';
import { syntheticWallet } from './support/wallet-proof-fixture.ts';

const source = { sourceNetwork: 'undeployed1' as const, sourceGenesisHash: '52'.repeat(32), sourceContractAddress: '53'.repeat(32) };
const wallet = syntheticWallet('organizer');
const other = syntheticWallet('different payout');
const txHash = 'a7'.repeat(32);
async function setup(t: TestContext, student = true) {
  const directory = mkdtempSync(join(tmpdir(), 'portkey-registration-'));
  const path = join(directory, 'test.sqlite');
  const authKey = randomBytes(32);
  const key = generateKeyPairSync('ed25519').privateKey;
  const verificationKey = relayVerificationKey(key);
  const script = derivePortkeyScript('be'.repeat(28), CARDANO_PREPROD_GENESIS_HASH);
  const config = loadCardanoConfig({ BLOCKFROST_PROJECT_ID: 'preprod' + 'a'.repeat(32), CARDANO_RELAYER_PKH: 'be'.repeat(28),
    CARDANO_SCRIPT_ADDRESS: script.scriptAddress, PORTKEY_RELAY_DESTINATION_POLICY_ID: script.policyId,
    PORTKEY_PURCHASE_VERIFICATION_KEY: verificationKey });
  const route = { ...source, destinationGenesisHash: config.destinationGenesisHash, destinationPolicyId: script.policyId };
  const state = {
    time: Date.UTC(2027, 0, 1), midnight: [] as string[], tiers: new Map<string, boolean>(), event: false,
    failEvent: false, failTier: false, prepared: 0, sent: 0, lost: false, depth: 0, offline: false,
    datum: undefined as EventRegistryData | undefined, phases: new Set<string>(), sentBytes: '',
  };
  const now = () => state.time;
  const included = { height: 100, hash: '12'.repeat(32), time: now() / 1000 };
  const cardano: CardanoServiceOptions = {
    config,
    evidence: {
      async assertPreprod() { if (state.offline) throw Error(); },
      async tip() { return { height: 99 + state.depth, hash: state.depth === 1 ? included.hash : '34'.repeat(32), time: now() / 1000 }; },
      async blockAt() { return included; },
      async assetExists() { return !!state.depth; },
      async assetUtxos(unit) {
        if (!state.depth || !state.datum) return [];
        return [{ address: script.scriptAddress, tx_hash: txHash, block: included.hash, block_time: included.time,
          block_height: included.height, output_index: 0, amount: [{ unit, quantity: '1' }, { unit: 'lovelace', quantity: '4000000' }],
          inline_datum: serializeData(encodeEventRegistryDatum(state.datum), 'JSON') }];
      },
    },
    async prepareRegistry(datum) {
      state.prepared++;
      state.datum = datum;
      return { txHash, signedTx: '80' };
    },
    client: {
      async fetchAddressUtxos() { return []; }, async fetchScriptUtxos() { return []; },
      async fetchTxInfo() { return { state: 'awaiting_confirmation' }; },
      async submitTx(bytes) {
        state.sent++;
        state.sentBytes = bytes;
        if (state.lost) throw Error();
        return txHash;
      },
    },
  };
  const studentEligibility = student ? {
    deployment: purchaseDeployment(source), emailKey: randomBytes(32), domains: ['example.test'],
  } : undefined;
  const open = () => purchaseFixture({ path, now, authKey, cardano, studentEligibility, purchases: db => student ? ({
    source, relay: createPurchaseRelay({ db, route, ttlMs: 10000, signingKey: key, async readFinalizedPermit() { throw Error(); } }),
    async openEventIssuer() {
      return {
        async inspect() { return { eventRegistered: state.event, tiers: state.tiers, block: included }; },
        async submit(id, tier, onSubmitted) {
          state.phases.add(String(db.prepare('SELECT phase FROM event_registration_jobs WHERE event_id=?').get(id)?.phase));
          state.midnight.push(tier?.id ?? 'event');
          if (!tier) {
            if (state.failEvent) throw Error('lost event acknowledgement');
            state.event = true;
          } else {
            if (state.failTier) throw Error('lost tier acknowledgement');
            state.tiers.set(tier.id, tier.studentOnly);
          }
          const txId = 'test-' + state.midnight.length;
          onSubmitted?.(txId);
          state.phases.add(String(db.prepare('SELECT phase FROM event_registration_jobs WHERE event_id=?').get(id)?.phase));
          return txId;
        },
        async close() {},
      };
    },
  }) : {} });
  let app = await open();
  t.after(async () => { await app.close(); rmSync(directory, { recursive: true, force: true }); });
  const owner = await app.signIn('host@example.test');
  const stranger = await app.signIn('other@example.test');
  const event = await app.createEvent(owner);
  if (!student) app.db.prepare('UPDATE ticket_tiers SET student_only=0 WHERE event_id=?').run(event.id);
  const base = '/events/' + event.id;
  const url = base + '/registration';
  const request = (addressHex: string, session = owner) =>
    app.request<CardanoWalletChallenge>('POST', url + '/challenge', session, { addressHex });
  async function signed(signer = wallet) {
    const challenge = await request(signer.addressHex);
    assert.equal(challenge.status, 200);
    return signer.signChallenge(challenge.data);
  }
  const enqueue = async () => {
    const response = await app.request<EventRegistrationProgress>('POST', url, owner, await signed());
    assert.equal(response.status, 202);
    assert.equal(response.data.phase, 'requested');
  };
  const status = async () => (await app.request<EventRegistrationProgress>('GET', url, owner)).data;
  const tick = async () => { state.time += 31000; await app.jobs.processOne(); return status(); };
  return { get app() { return app; }, owner, stranger, base, event, url, request, signed, enqueue, status, tick, state, open, config,
    async restart() { await app.close(); app = await open(); } };
}

test('registration requires the owner, CSRF and a live wallet proof bound to the exact event settings and session', async t => {
  const f = await setup(t);
  const { app, url, owner, stranger } = f;
  assert.equal((await f.request(wallet.addressHex, stranger)).status, 404);
  assert.equal((await f.request(wallet.addressHex, { ...owner, csrf: '' })).status, 403);
  assert.equal((await app.request('POST', f.base + '/chain-registration', owner, {})).data.error?.code, 'WALLET_REGISTRATION_REQUIRED');
  for (const address of ['60' + '11'.repeat(28), '61' + wallet.paymentKeyHash, '60' + '00'.repeat(28)]) {
    assert.equal((await f.request(address)).status, 400);
  }
  for (const path of [url, f.base + '/cardano-registry', '/cardano' + f.base + '/registry']) {
    assert.equal((await app.request('POST', path, owner, { organizerPkh: wallet.paymentKeyHash })).status, 400);
  }
  const proof = await f.signed();
  assert.equal((await app.request('POST', url, stranger, proof)).status, 404);
  f.state.time += 61_000;
  const second = await app.signIn('host@example.test');
  assert.equal((await app.request('POST', url, second, proof)).status, 403);
  assert.equal((await app.request('POST', url, owner, { ...proof, signature: '00' })).status, 403);
  assert.equal((await app.request('PATCH', f.base, owner, { royaltyBps: 400 })).status, 200);
  assert.equal((await app.request('POST', url, owner, proof)).status, 403);
  assert.equal(await f.status(), null);
  assert.equal(await app.jobs.processOne(), false);
  const fresh = await f.signed();
  const replies = await Promise.all([1, 2].map(() => app.request('POST', url, owner, fresh)));
  assert.deepEqual(replies.map(r => r.status).sort(), [202, 409]);
  assert.equal((await f.request(other.addressHex)).status, 409);
  assert.equal((await app.request('GET', url, stranger)).status, 404);
  assert.equal((await app.request('POST', url + '/retry', stranger, {})).status, 404);
  assert.equal(app.db.prepare('SELECT address_hex FROM event_registration_jobs').get()?.address_hex, wallet.addressHex);
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM purchase_relay_events').get()?.n, 1);
});

test('a legacy prepared registry needs the original wallet and resumes with exactly the saved bytes', async t => {
  const f = await setup(t, false);
  const { config, event, state } = f;
  state.datum = expectedRegistry(f.app.db, config, {}, event.id, wallet.paymentKeyHash);
  f.app.db.prepare(`INSERT INTO event_cardano_registry_attempts
    (event_id,attempt_id,policy_id,script_address,organizer_pkh,registry_json,state,tx_hash,signed_tx,created_at,updated_at)
    VALUES (?,?,?,?,?,?,'prepared',?,'81ab',?,?)`).run(event.id, '01'.repeat(32), config.policyId, config.scriptAddress,
    wallet.paymentKeyHash, JSON.stringify(state.datum), txHash, state.time, state.time);
  await f.restart();
  assert.equal(await f.app.jobs.processOne(), false);
  assert.equal((await f.request(other.addressHex)).status, 409);
  await f.enqueue();
  assert.equal((await f.tick()).phase, 'cardano_finality');
  assert.equal(state.sentBytes, '81ab');
  await f.restart();
  state.depth = 3;
  assert.equal((await f.tick()).phase, 'confirmed');
  assert.equal(state.prepared, 0);
  assert.equal(state.sent, 1);
});

test('one accepted request survives restart, freezes settings and waits for canonical Cardano depth after all Midnight tiers', async t => {
  const f = await setup(t);
  const { state, base, owner } = f;
  await f.enqueue();
  await f.restart();
  assert.equal((await f.status()).phase, 'requested');
  const peer = await f.open();
  try {
    await Promise.all([f.app.jobs.processOne(), peer.jobs.processOne()]);
  } finally { await peer.close(); }
  assert.deepEqual(state.phases, new Set(['midnight_event', 'midnight_tiers', 'midnight_finality']));
  assert.equal(state.midnight.length, 3);
  assert.deepEqual(new Set(state.midnight), new Set(['event', ...f.event.tiers.map(x => x.id)]));
  assert.equal(state.datum?.organizerPkh, wallet.paymentKeyHash);
  assert.equal((await f.status()).phase, 'cardano_finality');
  const readiness = () => f.app.request<{ purchaseReady: boolean; reason: string | null }>('GET',
    base + '/tiers/' + f.event.tiers.find(t => t.studentOnly)!.id + '/purchase-readiness', owner);
  assert.equal((await f.app.request('PATCH', base, owner, { visibility: 'listed' })).status, 200);
  assert.equal((await readiness()).data.reason, 'REGISTRATION_NOT_READY');
  assert.equal((await f.app.request('PATCH', base, owner, { visibility: 'draft' })).status, 200);
  assert.equal((await f.app.request('PATCH', base, owner, { royaltyBps: 0 })).status, 409);
  state.depth = 2;
  assert.equal((await f.tick()).phase, 'cardano_finality');
  state.depth = 3;
  assert.equal((await f.tick()).phase, 'confirmed');
  assert.equal((await f.app.request('PATCH', base, owner, { visibility: 'listed' })).status, 200);
  assert.equal((await readiness()).data.purchaseReady, true);
  assert.equal((await f.tick()).txHash, txHash);
  assert.equal(state.prepared, 1);
  assert.equal(state.sent, 1);
});

test('two separately signed requests share one job and a safe retry recovers from a provider outage', async t => {
  const f = await setup(t);
  const { app, url, owner, state } = f;
  const proofs = await Promise.all([f.signed(), f.signed()]);
  const responses = await Promise.all(proofs.map(proof => app.request('POST', url, owner, proof)));
  assert.deepEqual(responses.map(r => r.status), [202, 202]);
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM event_registration_jobs').get()?.n, 1);
  state.offline = true;
  assert.equal((await f.tick()).issue, 'unavailable');
  assert.equal(state.sent, 0);
  assert.equal(await app.jobs.processOne(), false);
  state.offline = false;
  assert.equal((await app.request('POST', url + '/retry', owner, {})).status, 202);
  assert.equal(await app.jobs.processOne(), true);
  assert.equal((await f.status()).phase, 'cardano_finality');
  assert.equal(state.sent, 1);
  assert.equal(state.midnight.length, 3);
});

test('a mismatched frozen Midnight tier halts before any transaction', async t => {
  const f = await setup(t);
  await f.enqueue();
  f.app.db.prepare('UPDATE event_midnight_registration_steps SET student_only=0 WHERE student_only=1').run();
  assert.equal((await f.tick()).phase, 'conflict');
  assert.deepEqual(f.state.midnight, []);
  assert.equal(f.state.sent, 0);
});

test('general-only registration never opens Midnight and safely resumes an interrupted lease and lost Cardano acknowledgement', async t => {
  const f = await setup(t, false);
  const { state } = f;
  await f.enqueue();
  assert.equal((await f.app.request('DELETE', f.base, f.owner)).status, 409);
  assert.equal((await f.app.request('PATCH', f.base, f.owner, { title: 'unsafe edit' })).status, 409);
  f.app.db.prepare('UPDATE event_registration_jobs SET lease_token=?,lease_until=?').run('lost', state.time + 10_000);
  await f.restart();
  assert.equal(await f.app.jobs.processOne(), false);
  state.lost = true;
  assert.equal((await f.tick()).issue, 'uncertain');
  await f.restart();
  assert.equal((await f.tick()).issue, 'uncertain');
  assert.equal(state.sent, 1);
  assert.equal(state.prepared, 1);
  assert.equal(f.app.db.prepare('SELECT COUNT(*) n FROM event_midnight_registrations').get()?.n, 0);
  state.depth = 3;
  assert.equal((await f.tick()).phase, 'confirmed');
});

test('ambiguous event and tier calls reconcile after restart, even beyond the SDK TTL, without blind resubmission', async t => {
  const f = await setup(t);
  const { state } = f;
  await f.enqueue();
  state.failEvent = true;
  await f.tick();
  await f.restart();
  state.time += 30 * 60_000;
  f.app.db.exec('UPDATE event_midnight_registration_steps SET retry_after=0');
  assert.equal((await f.tick()).issue, 'uncertain');
  assert.deepEqual(state.midnight, ['event']);
  state.event = true;
  state.failTier = true;
  await f.tick();
  await f.tick();
  assert.equal(state.midnight.length, 2);
  const id = state.midnight[1];
  state.tiers.set(id, f.event.tiers.find(tier => tier.id === id)!.studentOnly);
  state.failTier = false;
  assert.equal((await f.tick()).phase, 'cardano_finality');
  assert.equal(state.midnight.length, 3);
  assert.equal(state.sent, 1);
});

test('a changed route blocks queued work, and a safe retry only wakes the original job', async t => {
  const f = await setup(t);
  await f.enqueue();
  f.app.db.exec("UPDATE purchase_relay_events SET destination_policy_id=lower(hex(randomblob(28)))");
  assert.equal((await f.tick()).phase, 'conflict');
  assert.equal((await f.app.request('POST', f.url + '/retry', f.owner, {})).status, 202);
  assert.equal(await f.app.jobs.processOne(), false);
  assert.deepEqual(f.state.midnight, []);
  assert.equal(f.state.sent, 0);
});

test('confirmed registry returns only the signed Preprod payout address belonging to its organizer', async t => {
  const f = await setup(t, false);
  const addressHex = '00' + wallet.paymentKeyHash + '93'.repeat(28);
  const proof = await f.signed({ ...wallet, addressHex });
  assert.equal((await f.app.request('POST', f.url, f.owner, proof)).status, 202);
  assert.equal((await f.tick()).phase, 'cardano_finality');
  const registry = async () => (await f.app.request<{local: {organizerAddressHex: string | null} | null}>(
    'GET', '/cardano' + f.base + '/registry', f.owner)).data;
  assert.equal((await registry()).local?.organizerAddressHex, null);
  f.state.depth = 3;
  assert.equal((await f.tick()).phase, 'confirmed');
  await f.restart();
  assert.equal((await registry()).local?.organizerAddressHex, addressHex);
  for (const wrong of ['01' + addressHex.slice(2), other.addressHex]) {
    f.app.db.prepare('UPDATE event_registration_jobs SET address_hex=? WHERE event_id=?').run(wrong, f.event.id);
    assert.equal((await registry()).local?.organizerAddressHex, null);
  }
  assert.equal(f.state.sent, 1);
});
