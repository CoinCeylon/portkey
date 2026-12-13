import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { cst, DEFAULT_PROTOCOL_PARAMETERS, pubKeyAddress, serializeAddressObj, serializeData, type Action, type UTxO } from '@meshsdk/core';
import type { EventRegistryData } from '../../../packages/shared-types/cardano.ts';
import { encodeEventRegistryDatum } from '../../../packages/sdk/cardano/datum.ts';
import type { CardanoAssetOutput, CardanoEvidenceReader } from '../src/cardano/blockfrost-evidence.ts';
import { CARDANO_PREPROD_GENESIS_HASH, derivePortkeyScript, loadCardanoConfig } from '../src/cardano/config.ts';
import type { CardanoChainClient } from '../src/cardano/queries.ts';
import { createCardanoRegistry } from '../src/cardano/registry.ts';
import { createSerialQueue, type BlockfrostLikeProvider } from '../src/cardano/relayer.ts';
import { prepareEventRegistryOnPreprod } from '../src/cardano/tx-builders.ts';
import { openDatabase } from '../src/db.ts';
import { createPurchaseRelay } from '../src/purchase-relay.ts';
import { relayVerificationKey } from '../src/purchase-relay-key.ts';
import { insertRoutePin, purchaseDeployment } from '../src/purchase-route.ts';
import { purchaseFixture } from './support/purchase-fixture.ts';

const organizer = 'be'.repeat(28);
const signedTx = '8280';
const txHash = 'de'.repeat(32);
const source = { sourceNetwork: 'undeployed1' as const, sourceGenesisHash: '15'.repeat(32), sourceContractAddress: '18'.repeat(32) };
const deploymentTime = Date.UTC(2027, 0, 2, 10);

function latch() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  return { ready, release };
}

async function fixture(t: TestContext, student = false) {
  const directory = await mkdtemp(join(tmpdir(), 'portkey-cardano-registry-'));
  const path = join(directory, 'test.sqlite');
  const app = await purchaseFixture({ path, purchases: () => ({}) });
  let closed = false;
  t.after(async () => {
    if (!closed) await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const owner = await app.signIn('registry@example.test');
  const event = await app.createEvent(owner);
  const ownerId = String(app.db.prepare('SELECT owner_id FROM events WHERE id = ?').get(event.id)?.owner_id);
  if (!student) app.db.prepare('UPDATE ticket_tiers SET student_only = 0 WHERE event_id = ?').run(event.id);
  const key = generateKeyPairSync('ed25519').privateKey;
  const verificationKey = relayVerificationKey(key);
  const script = derivePortkeyScript(organizer, CARDANO_PREPROD_GENESIS_HASH);
  const config = loadCardanoConfig({ BLOCKFROST_PROJECT_ID: 'preprod' + 'a'.repeat(32), CARDANO_RELAYER_PKH: organizer,
    CARDANO_SCRIPT_ADDRESS: script.scriptAddress, PORTKEY_RELAY_DESTINATION_POLICY_ID: script.policyId,
    PORTKEY_PURCHASE_VERIFICATION_KEY: verificationKey });
  const pin = { ...source, destinationGenesisHash: config.destinationGenesisHash, destinationPolicyId: script.policyId, verificationKey };
  const purchases = (db: DatabaseSync) => ({
    source,
    relay: createPurchaseRelay({ db, route: pin, ttlMs: 1000, signingKey: key, async readFinalizedPermit() { throw new Error('unused'); } }),
  });
  function finalize() {
    app.db.prepare('INSERT INTO student_credential_configuration VALUES (1, ?, ?)').run(purchaseDeployment(source), 'f0'.repeat(32));
    app.db.prepare("INSERT INTO event_midnight_registrations VALUES (?, ?, ?, ?, 'registered', ?, ?)")
      .run(event.id, source.sourceNetwork, source.sourceGenesisHash, source.sourceContractAddress, 20, '23'.repeat(32));
    const step = app.db.prepare('INSERT INTO event_midnight_registration_steps (event_id, step_id, student_only) VALUES (?, ?, ?)');
    step.run(event.id, 'event', null);
    event.tiers.forEach((tier) => step.run(event.id, tier.id, Number(tier.studentOnly)));
    insertRoutePin(app.db, event.id, pin);
  }

  const state = { time: deploymentTime, lag: 0, prepare: 0, submitted: [] as string[], lost: false, exists: false,
    rejection: false, duplicate: false, visible: false, datum: undefined as EventRegistryData | undefined,
    wait: undefined as (() => Promise<void>) | undefined };
  const inclusion = { height: 100, hash: 'ad'.repeat(32), time: deploymentTime / 1000 };
  const evidence: CardanoEvidenceReader = {
    async assertPreprod() { if (state.rejection) throw new Error('network unavailable'); },
    async tip() { return { height: 103, hash: 'bc'.repeat(32), time: Math.floor(state.time / 1000) - state.lag }; },
    async blockAt() { return inclusion; },
    async assetExists() { return state.exists; },
    async assetUtxos(unit) {
      if (!state.visible || !state.datum) return [];
      const output: CardanoAssetOutput = { address: script.scriptAddress, tx_hash: txHash, output_index: 0,
        amount: [{ unit, quantity: '1' }, { unit: 'lovelace', quantity: '2000000' }],
        inline_datum: serializeData(encodeEventRegistryDatum(state.datum), 'JSON'),
        block_height: inclusion.height, block: inclusion.hash, block_time: inclusion.time };
      return state.duplicate ? [output, { ...output, output_index: 1 }] : [output];
    },
  };
  const client: CardanoChainClient = {
    async fetchAddressUtxos() { return []; }, async fetchScriptUtxos() { return []; },
    async fetchTxInfo() { return { state: 'awaiting_confirmation' }; },
    async submitTx(bytes) {
      state.submitted.push(bytes);
      if (state.lost) throw new Error('ambiguous acknowledgement');
      return txHash;
    },
  };
  const prepare = async (datum: EventRegistryData) => {
    state.prepare++;
    await state.wait?.();
    state.datum = datum;
    return { txHash, signedTx };
  };
  const worker = (db = app.db, options = config, reader: CardanoEvidenceReader | undefined = evidence) =>
    createCardanoRegistry(db, options, purchases(db), reader, client, createSerialQueue(), prepare, () => state.time);
  const submit = (service = worker()) => service.register(event.id, ownerId, organizer);
  const status = (service = worker()) => service.status(event.id);
  const row = (db = app.db) => db.prepare('SELECT * FROM event_cardano_registry_attempts WHERE event_id = ?').get(event.id);
  return { app, owner, event, path, finalize, state, worker, submit, status, row, config, client, purchases, evidence,
    async close() { await app.close(); closed = true; } };
}

test('Mesh prepares a two-tier registry funded above the validator floor when its inline datum requires it', async () => {
  const eventId = 'a18cf5b5-3a7d-4006-a09f-e66174cec635';
  const script = derivePortkeyScript(organizer, CARDANO_PREPROD_GENESIS_HASH);
  const relayerAddress = serializeAddressObj(pubKeyAddress(organizer), 0);
  const funding = (hash: string, quantity: string): UTxO => ({
    input: { txHash: hash.repeat(32), outputIndex: 0 },
    output: { address: relayerAddress, amount: [{ unit: 'lovelace', quantity }] },
  });
  const funds = [funding('63', '5000000'), funding('64', '25000000')];
  const provider = {
    async fetchProtocolParameters() { return DEFAULT_PROTOCOL_PARAMETERS; },
    async fetchCostModels() { return []; },
    async fetchUTxOs(hash: string) { return funds.filter((utxo) => utxo.input.txHash === hash); },
    async evaluateTx(): Promise<Action[]> {
      return [{ index: 0, tag: 'MINT', data: 'd87980', budget: { mem: 1_000_000, steps: 40_000_000 } }];
    },
    async submitTx() { assert.fail('Registry preparation must not broadcast'); },
  } as unknown as BlockfrostLikeProvider;
  const registry: EventRegistryData = {
    eventId, sourceGenesisHash: source.sourceGenesisHash, sourceContractAddress: source.sourceContractAddress,
    relayVerificationKey: '25'.repeat(32), organizerPkh: organizer, maxResaleBps: 10500, royaltyBps: 0, consumedPermits: [],
    tiers: ['611d0d97-91ea-4e49-9825-b4e8994d4335', '611d0d97-91ea-4e49-9825-b4e8994d4336']
      .map((tierId, i) => ({ tierId, studentOnly: i === 0, priceLovelace: 5_000_000, supply: 10, sold: 0 })),
  };
  const prepared = await prepareEventRegistryOnPreprod({
    ...script, registry, provider,
    relayer: {
      address: relayerAddress, pkh: organizer,
      async getUtxos() { return funds; },
      async signTx(unsigned) { return unsigned; },
    },
  });
  const tx = cst.Transaction.fromCbor(cst.HexBlob(prepared.signedTx));
  const output = tx.body().outputs().find((candidate) => candidate.address().toBech32() === script.scriptAddress);
  assert.ok(output);
  assert.ok(output.amount().coin() > 2_000_000n);
  assert.ok(output.datum()?.asInlineData());
  assert.equal(tx.getId(), prepared.txHash);
});

test('direct Cardano registration rejects any tier below the validator minimum before preparation', async (t) => {
  const f = await fixture(t);
  f.app.db.prepare('UPDATE ticket_tiers SET price_lovelace = 1999999 WHERE id = ?').run(f.event.tiers[1].id);
  await assert.rejects(f.submit(), { code: 'TIER_PRICE_TOO_LOW' });
  assert.equal(f.row(), undefined);
  assert.equal(f.state.prepare, 0);
});

test('student registry requires finalized matching Midnight tiers, issuer and pinned verification key', async (t) => {
  const f = await fixture(t, true);
  await assert.rejects(f.submit(), { code: 'MIDNIGHT_REGISTRATION_REQUIRED' });
  f.finalize();
  f.app.db.prepare('UPDATE event_midnight_registrations SET source_contract_address = ?').run('43'.repeat(32));
  await assert.rejects(f.submit(), { code: 'CREDENTIAL_DEPLOYMENT_MISMATCH' });
  f.app.db.prepare('UPDATE event_midnight_registrations SET source_contract_address = ?').run(source.sourceContractAddress);
  await assert.rejects(f.submit(f.worker(f.app.db, { ...f.config, relayVerificationKey: '12'.repeat(32) })), { code: 'ROUTE_CONFLICT' });
  f.app.db.prepare("DELETE FROM event_midnight_registration_steps WHERE step_id <> 'event'").run();
  await assert.rejects(f.submit(), { code: 'MIDNIGHT_REGISTRATION_REQUIRED' });
  assert.equal(f.row(), undefined);
  assert.equal(f.state.prepare, 0);
});

test('a matching finalized student registry and exact relay pin allow one preparation', async (t) => {
  const f = await fixture(t, true);
  f.finalize();
  assert.equal((await f.submit()).state, 'submitted');
  assert.equal(f.state.datum?.sourceContractAddress, source.sourceContractAddress);
  assert.deepEqual(f.state.submitted, [signedTx]);
});

test('concurrent requests on separate connections freeze settings and submit one stored transaction', async (t) => {
  const f = await fixture(t);
  const peer = openDatabase(f.path);
  t.after(() => peer.close());
  const entered = latch();
  const release = latch();
  f.state.wait = async () => { entered.release(); await release.ready; };
  const first = f.submit();
  try {
    await Promise.race([entered.ready, first.then(() => assert.fail('preparation was not reached'))]);
    assert.equal(f.row(peer)?.state, 'preparing');
    const path = `/events/${f.event.id}`;
    const status = await f.app.request<{ settingsFrozen: boolean; chainStatus: string }>('GET', path, f.owner);
    assert.equal(status.data.chainStatus, 'unregistered');
    assert.equal(status.data.settingsFrozen, true);
    assert.equal((await f.app.request('PATCH', path, f.owner, { visibility: 'draft' })).status, 200);
    assert.equal((await f.app.request('PATCH', path, f.owner, { poster: '/posters/mora.jpg' })).data.error?.code, 'EVENT_SETTINGS_FROZEN');
    assert.equal((await f.app.request('DELETE', path, f.owner)).data.error?.code, 'EVENT_SETTINGS_FROZEN');
    assert.equal((await f.submit(f.worker(peer))).state, 'submitted');
    const patch = await f.app.request('PATCH', `/events/${f.event.id}`, f.owner, { royaltyBps: 100 });
    assert.equal(patch.data.error?.code, 'EVENT_SETTINGS_FROZEN');
  } finally { release.release(); }
  await first;
  assert.equal(f.row()?.tx_hash, txHash);
  assert.equal(f.row()?.signed_tx, signedTx);
  assert.deepEqual(f.state.submitted, [signedTx]);
  assert.equal(f.state.prepare, 1);
});

test('an unresolved transaction blocks a different event from reserving the relayer', async (t) => {
  const f = await fixture(t);
  const second = await f.app.createEvent(f.owner, 'Second event');
  f.app.db.prepare('UPDATE ticket_tiers SET student_only = 0 WHERE event_id = ?').run(second.id);
  const ownerId = f.app.db.prepare('SELECT owner_id FROM events WHERE id = ?').get(second.id)?.owner_id;
  assert.ok(typeof ownerId === 'string');
  assert.equal((await f.submit()).state, 'submitted');
  const peer = openDatabase(f.path);
  t.after(() => peer.close());
  await assert.rejects(f.worker(peer).register(second.id, ownerId, organizer), { code: 'CARDANO_RELAYER_BUSY' });
  assert.equal(f.state.prepare, 1);
  assert.deepEqual(f.state.submitted, [signedTx]);
});

test('restart after preparation recovers the exact SQLite transaction before broadcasting', async (t) => {
  const f = await fixture(t);
  f.app.db.exec(`CREATE TRIGGER interrupted BEFORE UPDATE ON event_cardano_registry_attempts
    WHEN NEW.state = 'submitting' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
  await assert.rejects(f.submit(), /interrupted/);
  assert.equal(f.row()?.state, 'prepared');
  assert.equal(f.state.submitted.length, 0);
  f.app.db.exec('DROP TRIGGER interrupted');
  await f.close();
  f.state.time += 60_000;
  const peer = openDatabase(f.path);
  t.after(() => peer.close());
  assert.equal((await f.submit(f.worker(peer))).state, 'submitted');
  assert.deepEqual(f.state.submitted, [signedTx]);
  assert.equal(f.state.prepare, 1);
});

test('lost submission acknowledgement persists uncertainty and reconciles canonical registry without another broadcast', async (t) => {
  const f = await fixture(t);
  f.state.lost = true;
  assert.equal((await f.submit()).state, 'uncertain');
  assert.equal(f.row()?.tx_hash, txHash);
  await f.close();
  const peer = openDatabase(f.path);
  t.after(() => peer.close());
  const restarted = f.worker(peer);
  assert.equal((await f.submit(restarted)).state, 'uncertain');
  f.state.visible = true;
  assert.equal((await f.status(restarted)).state, 'confirmed');
  assert.equal(f.row(peer)?.state, 'confirmed');
  assert.deepEqual(f.state.submitted, [signedTx]);
});

test('stale, missing and conflicting evidence never start a registry transaction', async (t) => {
  const f = await fixture(t);
  f.state.lag = 121;
  await assert.rejects(f.submit(), { code: 'CARDANO_PROVIDER_UNAVAILABLE' });
  f.state.lag = 0;
  f.state.exists = true;
  await assert.rejects(f.submit(), { code: 'REGISTRY_CONFLICT' });
  const withoutRelayer = createCardanoRegistry(f.app.db, f.config, f.purchases(f.app.db), f.evidence,
    f.client, createSerialQueue(), undefined, () => f.state.time);
  f.state.exists = false;
  await assert.rejects(f.submit(withoutRelayer), { code: 'CARDANO_RELAYER_UNAVAILABLE' });
  assert.equal(f.state.prepare, 0);
  assert.equal(f.row(), undefined);
  const off = createCardanoRegistry(f.app.db, f.config, {}, undefined, null, createSerialQueue(), undefined, () => f.state.time);
  assert.equal((await f.status(off)).state, 'unavailable');
});

test('the canonical registry view rejects duplicate beacons and changed immutable ticket settings', async (t) => {
  const f = await fixture(t);
  await f.submit();
  f.state.visible = true;
  f.state.duplicate = true;
  assert.equal((await f.status()).state, 'conflict');
  f.state.duplicate = false;
  assert.ok(f.state.datum);
  f.state.datum = { ...f.state.datum, royaltyBps: 2000 };
  assert.equal((await f.status()).state, 'conflict');
  assert.deepEqual(f.state.submitted, [signedTx]);
});

test('migration 011 preserves existing registry and legacy gate rows from version 10', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'portkey-registry-migration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'old.sqlite');
  const old = new DatabaseSync(path);
  const migrations = new URL('../migrations/', import.meta.url);
  const files = (await readdir(migrations)).sort().slice(0, 10);
  old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT');
  for (const [index, filename] of files.entries()) {
    old.exec(await readFile(new URL(filename, migrations), 'utf8'));
    old.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(index + 1, filename);
  }
  const eventId = '72d3650a-dabc-40d5-89d3-ba491e85d79f';
  old.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)').run('old-owner', 'historic@example.test', 0);
  old.prepare('INSERT INTO organiser_profiles VALUES (?, ?, ?)').run('old-owner', 'Historical host', 0);
  old.prepare(`INSERT INTO events (id, owner_id, title, description, venue, city, category, starts_at, ends_at, time_zone,
    visibility, resale_cap_bps, royalty_bps, created_at, updated_at) VALUES (?, 'old-owner', 'E', 'D', 'V', 'C', 'Campus',
    '2027-01-02T10:00:00Z', '2027-01-02T11:00:00Z', 'UTC', 'draft', 10000, 0, 0, 0)`).run(eventId);
  const policy = randomBytes(28).toString('hex');
  old.prepare('INSERT INTO event_cardano_registries VALUES (?, ?, ?, ?, ?, ?)').run(eventId, policy, 'script', organizer, txHash, 0);
  old.prepare('INSERT INTO cardano_gate_redemptions VALUES (?, ?, NULL, NULL, ?, 1, ?, NULL, NULL)')
    .run(organizer, eventId, organizer, 'submitted');
  old.close();
  const db = openDatabase(path);
  try {
    assert.equal(db.prepare('SELECT policy_id FROM event_cardano_registries').get()?.policy_id, policy);
    assert.equal(db.prepare('SELECT redeem_state FROM cardano_gate_redemptions').get()?.redeem_state, 'submitted');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM event_cardano_registry_attempts').get()?.n, 0);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});
