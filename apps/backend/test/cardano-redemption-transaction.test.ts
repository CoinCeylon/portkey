import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cst, DEFAULT_PROTOCOL_PARAMETERS, pubKeyAddress, serializeAddressObj, serializeData, type Action, type UTxO } from '@meshsdk/core';
import { ed25519 } from '@noble/curves/ed25519.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { encodeTicketRefDatum, type PlutusDataJson } from '../../../packages/sdk/cardano/datum.ts';
import type { TicketRefData } from '../../../packages/shared-types/cardano.ts';
import { CARDANO_PREPROD_GENESIS_HASH, derivePortkeyScript, loadCardanoConfig } from '../src/cardano/config.ts';
import type { CardanoAssetOutput } from '../src/cardano/blockfrost-evidence.ts';
import { prepareRedemptionTransaction, sameDatum } from '../src/cardano/redemption-transaction.ts';
import type { BlockfrostLikeProvider, RelayerWalletHandle } from '../src/cardano/relayer.ts';
import type { FoundCardanoTicket } from '../src/cardano/ownership-provider.ts';
import { createGateRedemption } from '../src/gate-redemption.ts';
import { createRedemptionStore } from '../src/cardano/redemption-store.ts';
import { relayerBusy } from '../src/cardano/relayer-reservations.ts';
import { openDatabase } from '../src/db.ts';
import { eventTime, gateQrFixture } from './support/gate-qr-fixture.ts';

const seed = blake2b(Buffer.from('Portkey public deterministic redemption test'));
const secret = seed.slice(0, 32);
const publicKey = ed25519.getPublicKey(secret);
const pkh = Buffer.from(blake2b(publicKey, { dkLen: 28 })).toString('hex');
const holder = '16'.repeat(28);
const holderAddress = serializeAddressObj(pubKeyAddress(holder), 0);
const relayerAddress = serializeAddressObj(pubKeyAddress(pkh), 0);
const script = derivePortkeyScript(pkh, CARDANO_PREPROD_GENESIS_HASH);
const config = loadCardanoConfig({
  CARDANO_RELAYER_PKH: pkh,
  CARDANO_SCRIPT_ADDRESS: script.scriptAddress,
  PORTKEY_RELAY_DESTINATION_POLICY_ID: script.policyId,
});
const route = { destinationGenesisHash: CARDANO_PREPROD_GENESIS_HASH, policyId: script.policyId };
const eventId = '8288278a-6530-454f-b7c7-f027c574a08f';
const tierId = 'ecf9c6a0-9920-4b26-8fc6-ff5d21e91081';
const suffix = '59'.repeat(28);
const userUnit = script.policyId + '000de140' + suffix;
const referenceUnit = script.policyId + '000643b0' + suffix;
const point = { blockHeight: 100, blockHash: '68'.repeat(32), observedAtUnixMs: eventTime };
const binding = {
  ticket: { ...route, assetNameHex: '000de140' + suffix },
  eventId, tierId, ownerPaymentKeyHash: holder, reservedOwnership: point, checkInId: '82'.repeat(32), attemptId: '71'.repeat(32),
};
const ticketDatum: TicketRefData = {
  name: 'Public deterministic transaction fixture', version: 1,
  extra: { eventId, tierId, faceValueLovelace: 3_000_000, maxResaleBps: 10500, royaltyBps: 0, organizerPkh: pkh,
    authorizedHolderPkh: holder, studentOnly: false, status: 'active' },
};
function datum(value: TicketRefData) {
  const data = encodeTicketRefDatum(value);
  const metadata = 'fields' in data && data.fields[0] as PlutusDataJson;
  if (metadata && 'map' in metadata) metadata.map.push({ k: { bytes: '74657374' }, v: { int: 42 } });
  return serializeData(data, 'JSON');
}
const ada = (quantity: string) => ({ unit: 'lovelace', quantity });
function output(tx: string, address: string, asset: string, inline_datum: string | null): CardanoAssetOutput {
  return { tx_hash: tx.repeat(32), output_index: 1, address, inline_datum,
    amount: [ada('5000000'), { unit: asset, quantity: '1' }], block: point.blockHash,
    block_height: point.blockHeight, block_time: eventTime / 1000 };
}

function fixture() {
  const referenceOutput = output('24', script.scriptAddress, referenceUnit, datum(ticketDatum));
  const userOutput = output('35', holderAddress, userUnit, null);
  const ticket: FoundCardanoTicket = { state: 'found', status: 'admissible', data: ticketDatum.extra, eventId, tierId,
    ownerPaymentKeyHash: holder, userOutput, referenceOutput, userUnit, referenceUnit };
  const utxo = (txHash: string, quantity: string): UTxO => ({
    input: { txHash: txHash.repeat(32), outputIndex: 0 }, output: { address: relayerAddress, amount: [ada(quantity)] },
  });
  const collateral = utxo('0c', '6000000');
  const fee = utxo('0f', '30000000');
  const at = (o: CardanoAssetOutput): UTxO => ({
    input: { txHash: o.tx_hash, outputIndex: o.output_index },
    output: { address: o.address, amount: o.amount, ...(o.inline_datum ? { plutusData: o.inline_datum } : {}) },
  });
  const all = [at(referenceOutput), at(userOutput), collateral, fee];
  const counts = { submitted: 0, evaluated: 0, signed: 0 };
  const provider = {
    async fetchProtocolParameters() { return DEFAULT_PROTOCOL_PARAMETERS; },
    async fetchCostModels() { return []; },
    async fetchUTxOs(hash: string, index?: number) {
      return all.filter(({ input }) => input.txHash === hash && (index === undefined || input.outputIndex === index));
    },
    async evaluateTx(tx: string): Promise<Action[]> {
      counts.evaluated++;
      const body = cst.Transaction.fromCbor(cst.HexBlob(tx)).body();
      const index = body.inputs().values().findIndex((input) => input.transactionId() === referenceOutput.tx_hash);
      assert.ok(index >= 0);
      return [{ index, tag: 'SPEND', data: 'd87980', budget: { mem: 1_000_000, steps: 40_000_000 } }];
    },
    async submitTx() { counts.submitted++; throw new Error('Unexpected submission'); },
  } as unknown as BlockfrostLikeProvider;
  const relayer: RelayerWalletHandle = {
    address: relayerAddress, pkh, async getUtxos() { return [collateral, fee, at(userOutput)]; },
    async signTx(txHex) {
      counts.signed++;
      const tx = cst.Transaction.fromCbor(cst.HexBlob(txHex));
      const witness = tx.witnessSet();
      const signature = ed25519.sign(Buffer.from(tx.getId(), 'hex'), secret);
      witness.setVkeys(cst.CborSet.fromCore([[cst.Ed25519PublicKeyHex(Buffer.from(publicKey).toString('hex')),
        cst.Ed25519SignatureHex(Buffer.from(signature).toString('hex'))]], cst.VkeyWitness.fromCore));
      tx.setWitnessSet(witness);
      return tx.toCbor();
    },
  };
  const args = { config, provider, relayer, binding, ticket, admissionEndsAt: eventTime + 30_800,
    now: () => eventTime, signal: new AbortController().signal };
  return { args, ticket, provider, relayer, collateral, fee, counts };
}

test('Mesh prepares, evaluates and signs the exact CIP-31 redemption with distinct fee and collateral inputs', async () => {
  const f = fixture();
  const prepared = await prepareRedemptionTransaction(f.args);
  const tx = cst.Transaction.fromCbor(cst.HexBlob(prepared.signedTx));
  const body = tx.body();
  assert.equal(prepared.transactionId, tx.getId());
  assert.deepEqual(prepared.feeInputs, [f.fee.input]);
  assert.deepEqual(prepared.collateral, f.collateral.input);
  assert.deepEqual(body.referenceInputs()?.values().map((input) => input.transactionId()), [f.ticket.userOutput.tx_hash]);
  assert.ok(!body.inputs().values().some((input) => input.transactionId() === f.ticket.userOutput.tx_hash));
  assert.ok(!body.inputs().values().some((input) => input.transactionId() === f.collateral.input.txHash));
  assert.equal(prepared.validUntilUnixMs, eventTime + 30_000);
  assert.ok(sameDatum(prepared.redeemedDatum, datum({ ...ticketDatum, extra: { ...ticketDatum.extra, status: 'redeemed' } })));
  assert.equal(f.counts.submitted, 0);
  assert.ok(f.counts.evaluated > 0);
  assert.equal(f.counts.signed, 1);
});

test('wrong reservation bindings, reference unit, expired validity and modified signing body cannot prepare', async () => {
  const f = fixture();
  for (const overrides of [{ ownerPaymentKeyHash: pkh }, { eventId: tierId }, { tierId: eventId },
    { ticket: { ...binding.ticket, policyId: '00'.repeat(28) } }]) {
    await assert.rejects(prepareRedemptionTransaction({ ...f.args, binding: { ...binding, ...overrides } }), /reservation/);
  }
  await assert.rejects(prepareRedemptionTransaction({
    ...f.args, ticket: { ...f.ticket, referenceOutput: { ...f.ticket.referenceOutput, amount: [{ unit: userUnit, quantity: '1' }] } },
  }), /reservation/);
  await assert.rejects(prepareRedemptionTransaction({ ...f.args, admissionEndsAt: eventTime + 1 }), /expired/);
  await assert.rejects(prepareRedemptionTransaction({ ...f.args, relayer: {
    ...f.relayer, async signTx(unsigned) {
      const tx = cst.Transaction.fromCbor(cst.HexBlob(unsigned));
      const body = tx.body();
      body.setFee(body.fee() + 1n);
      tx.setBody(body);
      return tx.toCbor();
    },
  } }), /changed/);
  assert.equal(f.counts.submitted, 0);
});

test('durable preparation survives the worker handoff and restart, with an unresolved relayer reservation', async (t) => {
  const f = await gateQrFixture(t, { persistent: true });
  f.grant();
  const qr = await f.qr();
  const reply = await f.app.request('POST', f.base + '/check-ins', f.scanner, { qr, gate: 'north' });
  assert.equal(reply.status, 202);
  const built = await prepareRedemptionTransaction(fixture().args);
  const prep = { ...built, preparationPoint: point };
  const from = (db: typeof f.app.db) => {
    const store = createRedemptionStore(db, f.now);
    return createGateRedemption(db, { route: f.gateSessions.route, minimumConfirmations: 3, provider: {
      async inspect(binding) {
        return { state: 'available', binding, ownerPaymentKeyHash: binding.ownerPaymentKeyHash, observation: binding.reservedOwnership };
      },
      async prepare(binding, _observation, signal) {
        const saved = store.persist(binding, prep, signal);
        const duplicate = store.persist(binding, { ...prep, transactionId: '00'.repeat(32) }, signal);
        assert.deepEqual(duplicate, saved);
        return { binding, transaction: saved };
      },
      async submit(binding, transaction) {
        assert.equal(store.get(binding, transaction)?.signedTx, built.signedTx);
        assert.equal(relayerBusy(db, f.now()), true);
        throw new Error('Lost acknowledgement');
      },
      async reconcile(binding, transaction) {
        assert.equal(store.get(binding, transaction)?.signedTx, built.signedTx);
        return { state: 'confirmed', binding, transactionId: transaction.transactionId,
          observation: { blockHeight: 104, blockHash: 'ac'.repeat(32), observedAtUnixMs: f.now() },
          evidence: { transactionId: transaction.transactionId, blockHeight: 102, blockHash: 'ab'.repeat(32) } };
      },
    } }, f.now);
  };
  assert.equal(await from(f.app.db).processOne(), true);
  assert.equal(f.app.db.prepare('SELECT COUNT(*) AS n FROM cardano_redemption_transactions').get()?.n, 1);
  assert.equal(f.app.db.prepare('SELECT state FROM gate_redemptions').get()?.state, 'redemption_uncertain');
  const peer = await f.openPeer();
  f.state.time += 30_000;
  assert.equal(await from(peer.db).processOne(), true);
  assert.equal(f.app.db.prepare('SELECT state FROM gate_redemptions').get()?.state, 'redemption_confirmed');
  assert.equal(relayerBusy(f.app.db, f.now()), false);
});

test('migration 012 preserves a version 11 registry database and creates an empty preparation table', async (t) => {
  const f = await gateQrFixture(t, { persistent: true });
  const path = f.app.db.prepare("SELECT file FROM pragma_database_list WHERE name = 'main'").get()?.file;
  assert.ok(typeof path === 'string');
  f.app.db.exec('DROP TABLE cardano_redemption_transactions; DELETE FROM schema_migrations WHERE version = 12');
  await f.close();
  const db = openDatabase(path);
  try {
    assert.equal(db.prepare('SELECT name FROM schema_migrations WHERE version = 12').get()?.name, '012_cardano_redemption_transactions.sql');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cardano_redemption_transactions').get()?.n, 0);
    assert.ok(Number(db.prepare('SELECT COUNT(*) AS n FROM events').get()?.n) > 0);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});
