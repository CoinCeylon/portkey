import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { signGateQr } from '../../../packages/sdk/gate-qr.ts';
import type { GateCheckInInfo } from '../../../packages/shared-types/gate-checkin.ts';
import type { GateSessionInfo } from '../../../packages/shared-types/gate-session.ts';
import type { CardanoWalletChallenge } from '../../../packages/shared-types/wallet-signature.ts';
import vector from '../../../tests/gate-qr-v1.fixture.json' with { type: 'json' };
import { createCardanoTicketRedemptionProvider, CARDANO_PREPARATION_TIMEOUT_MS } from '../src/cardano/redemption-provider.ts';
import { createSerialQueue } from '../src/cardano/relayer.ts';
import { createGateRedemption } from '../src/gate-redemption.ts';
import { openDatabase } from '../src/db.ts';
import type { TicketRedemptionProvider } from '../src/ticket-redemption.ts';
import { pkh, redemptionMeshFixture } from './support/cardano-redemption-mesh.ts';
import { addressOf, cardanoOwnershipFixture, holder, notFound, stableTip, transferee } from './support/cardano-ownership-fixture.ts';
import { eventTime, privateKey } from './support/gate-qr-fixture.ts';

const included = { height: 302, hash: '4a'.repeat(32), time: eventTime / 1000 + 5 };
const external = '6d'.repeat(32);

async function fixture(t: TestContext) {
  const f = await cardanoOwnershipFixture(t, { organizer: pkh, persistent: true });
  const reference = f.state.assets.get(f.refUnit)![0];
  const mesh = redemptionMeshFixture(reference, f.userOutput);
  const queue = createSerialQueue();
  const issued = await f.app.request<CardanoWalletChallenge>('POST', f.base + '/gate-sessions/challenge', f.attendee, {
    policyId: f.ticket.policyId, assetNameHex: f.ticket.assetNameHex, addressHex: holder.addressHex,
    temporaryPublicKey: vector.temporaryPublicKeyHex,
  });
  assert.equal(issued.status, 200);
  const session = await f.app.request<GateSessionInfo>('POST', f.base + '/gate-sessions', f.attendee, holder.signChallenge(issued.data));
  assert.equal(session.status, 201);
  const rendered = await signGateQr(session.data, privateKey, f.now);
  assert.ok(rendered);
  const reservation = await f.app.request<GateCheckInInfo>('POST', f.base + '/check-ins', f.owner, { qr: rendered.qr });
  assert.equal(reservation.status, 202);
  const checkIn = reservation.data;
  const checkInPath = f.base + '/check-ins/' + checkIn.checkInId;

  const dbRow = () => f.app.db.prepare('SELECT * FROM cardano_redemption_transactions').get();
  const transactionId = () => {
    const id = dbRow()?.transaction_id;
    assert.ok(typeof id === 'string');
    return id;
  };
  const state = {
    submissions: [] as string[], lose: false, indexed: false, shallow: false, invalid: false,
    orphan: false, incorrectDatum: false, noReference: false, outage: false, timeout: false,
    external: false, expiredDepth: false, afterPrepare: undefined as (() => void) | undefined,
  };
  const longTip = { height: 320, hash: '9b'.repeat(32), time: eventTime / 1000 + 170 };
  const blockTip = () => ({ height: included.height + (state.shallow ? 0 : 2), hash: state.shallow ? included.hash : '8d'.repeat(32),
    time: included.time + (state.shallow ? 0 : 10) });

  function transition() {
    const saved = dbRow();
    const redeemed = f.setReference({ ...f.ticketRef, extra: { ...f.ticketRef.extra, status: 'redeemed' } });
    const savedDatum = saved ? JSON.parse(String(saved.evidence_json)).redeemedDatum : redeemed.inline_datum;
    const output = { ...redeemed, tx_hash: state.external ? external : transactionId(), block: included.hash,
      block_height: included.height, block_time: included.time, inline_datum: savedDatum };
    f.state.assets.set(f.refUnit, [output]);
    return output;
  }

  f.state.response = async (path, signal, init) => {
    if (path === 'tx/submit') {
      assert.equal(init?.method, 'POST');
      assert.equal(new Headers(init.headers).get('content-type'), 'application/cbor');
      assert.ok(init?.body instanceof Uint8Array);
      const cb = Buffer.from(init.body).toString('hex');
      assert.equal(cb, dbRow()?.signed_tx);
      const marker = f.app.db.prepare('SELECT prepared_tx_id, submission_started_at FROM gate_redemptions').get();
      assert.equal(marker?.prepared_tx_id, transactionId());
      assert.ok(marker?.submission_started_at);
      state.submissions.push(cb);
      return state.lose ? Response.json({}, { status: 500 }) : Response.json(transactionId());
    }
    if (path === 'blocks/302') return Response.json(state.orphan ? { ...included, hash: '5f'.repeat(32) } : included);
    if (path === 'blocks/318') return Response.json({
      ...longTip, height: 318, hash: '6e'.repeat(32), time: eventTime / 1000 + (state.expiredDepth ? 160 : 110),
    });
    const match = /^txs\/([0-9a-f]{64})(\/utxos)?$/.exec(path);
    if (!match) return;
    if (state.outage) return Response.json([], { status: 429 });
    if (state.timeout) return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const hash = match[1];
    const isExternal = state.external && hash === external;
    if (!(isExternal || (state.indexed && hash === transactionId()))) return notFound();
    if (!match[2]) return Response.json({ hash, block: included.hash, block_height: included.height,
      block_time: included.time, valid_contract: !state.invalid, asset_mint_or_burn_count: 0 });
    const saved = dbRow();
    const current = f.state.assets.get(f.refUnit)![0];
    const fee = { ...mesh.fee.output, tx_hash: mesh.fee.input.txHash, output_index: mesh.fee.input.outputIndex,
      inline_datum: null, collateral: false };
    const txInputs = isExternal ? [] : [fee, { ...f.userOutput, reference: !state.noReference, collateral: false }];
    return Response.json({ hash, inputs: [{ ...reference, collateral: false, reference: false }, ...txInputs],
      outputs: [{ ...current, collateral: false, inline_datum: state.incorrectDatum ? reference.inline_datum :
        saved && !isExternal ? JSON.parse(String(saved.evidence_json)).redeemedDatum : current.inline_datum }] });
  };

  const status = async () => (await f.app.request<GateCheckInInfo>('GET', checkInPath, f.owner)).data;
  const worker = (db = f.app.db) => {
    const provider = createCardanoTicketRedemptionProvider({
      db, config: f.config, purchases: {}, evidence: f.evidence, mesh: mesh.provider, relayer: mesh.relayer, queue, now: f.now,
    });
    const wrapping: TicketRedemptionProvider = { ...provider, async prepare(...args) {
      const prepared = await provider.prepare(...args);
      state.afterPrepare?.();
      return prepared;
    } };
    return createGateRedemption(db, { route: f.route, provider: wrapping, minimumConfirmations: 3,
      preparationTimeoutMs: CARDANO_PREPARATION_TIMEOUT_MS }, f.now);
  };
  function advance(ms: number) { f.state.time += ms; }
  return { f, state, mesh, worker, status, dbRow, transactionId, transition, advance, blockTip, longTip, queue };
}

test('a lost acknowledgement is recovered after restart by checking the actual transaction effects', async (t) => {
  const x = await fixture(t);
  x.state.lose = true;
  assert.equal(await x.worker().processOne(), true);
  assert.equal((await x.status()).state, 'redemption_uncertain');
  const id = x.transactionId();
  assert.deepEqual(x.state.submissions, [x.dbRow()?.signed_tx]);
  x.state.indexed = true;
  x.transition();
  x.advance(30_000);
  x.f.state.tip = x.blockTip();
  const peer = openDatabase(x.f.path!);
  t.after(() => peer.close());
  assert.equal(await x.worker(peer).processOne(), true);
  const result = await x.status();
  assert.equal(result.state, 'redemption_confirmed');
  assert.deepEqual(result.confirmation, { transactionId: id, blockHeight: included.height, blockHash: included.hash, confirmations: 3 });
  assert.equal(x.state.submissions.length, 1);
  assert.equal(x.mesh.counts.signed, 1);
  assert.ok(!JSON.stringify(result).includes(String(x.dbRow()?.signed_tx)));
});

test('shallow inclusion, a rollback and incorrect output or reference evidence do not grant confirmation', async (t) => {
  const x = await fixture(t);
  assert.equal(await x.worker().processOne(), true);
  x.state.indexed = true;
  x.transition();
  x.advance(5_000);
  x.state.shallow = true;
  x.f.state.tip = x.blockTip();
  await x.worker().processOne();
  assert.equal((await x.status()).state, 'redemption_submitted');
  x.advance(5_000);
  x.f.state.tip = { ...stableTip, time: eventTime / 1000 + 8 };
  await x.worker().processOne();
  assert.equal((await x.status()).state, 'redemption_uncertain');
  x.advance(30_000);
  x.state.shallow = false;
  x.state.orphan = true;
  x.f.state.tip = x.blockTip();
  await x.worker().processOne();
  assert.equal((await x.status()).state, 'redemption_uncertain');
  x.advance(30_000);
  x.state.orphan = false;
  x.state.noReference = true;
  await x.worker().processOne();
  assert.equal((await x.status()).state, 'redemption_uncertain');
  x.advance(30_000);
  x.state.noReference = false;
  x.state.incorrectDatum = true;
  await x.worker().processOne();
  assert.equal((await x.status()).state, 'redemption_uncertain');
  x.advance(30_000);
  x.state.incorrectDatum = false;
  x.f.state.tip = { ...x.blockTip(), time: x.f.now() / 1000 - 5 };
  await x.worker().processOne();
  assert.equal((await x.status()).state, 'redemption_confirmed');
});

test('canonical phase-two failure and a real external transition have separate terminal states', async (t) => {
  const failed = await fixture(t);
  await failed.worker().processOne();
  failed.state.indexed = true;
  failed.state.invalid = true;
  failed.advance(20_000);
  failed.f.state.tip = failed.blockTip();
  await failed.worker().processOne();
  const rejected = await failed.status();
  assert.equal(rejected.state, 'redemption_failed');
  assert.equal(rejected.failure, 'transaction_rejected');

  const x = await fixture(t);
  await x.worker().processOne();
  x.state.external = true;
  x.transition();
  x.f.state.tip = x.blockTip();
  x.advance(20_000);
  await x.worker().processOne();
  const result = await x.status();
  assert.equal(result.state, 'redemption_conflict');
  assert.equal(result.failure, 'external_redemption');
  assert.equal(result.confirmation, undefined);
  assert.equal(result.transactionId, x.transactionId());
});

test('owner change or any spend of the exact user reference prevents submission and replacement', async (t) => {
  for (const changedOwner of [true, false]) {
    const x = await fixture(t);
    x.state.afterPrepare = () => x.f.state.assets.set(x.f.userUnit, [{
      ...x.f.userOutput, address: changedOwner ? addressOf(transferee.paymentKeyHash) : x.f.userOutput.address,
      output_index: 7,
    }]);
    await x.worker().processOne();
    const id = x.transactionId();
    assert.equal((await x.status()).state, 'redemption_uncertain');
    assert.equal(x.state.submissions.length, 0);
    x.advance(30_000);
    await x.worker().processOne();
    assert.equal(x.state.submissions.length, 0);
    assert.equal(x.transactionId(), id);
    assert.equal(x.mesh.counts.signed, 1);
  }
});

test('missing lookup permits only identical rebroadcast while eligible; expiry needs mature chain evidence', async (t) => {
  const x = await fixture(t);
  x.state.lose = true;
  await x.worker().processOne();
  x.advance(30_000);
  x.state.lose = false;
  await x.worker().processOne();
  assert.deepEqual(x.state.submissions, [x.dbRow()?.signed_tx, x.dbRow()?.signed_tx]);
  assert.equal(x.mesh.counts.signed, 1);
  x.advance(145_000);
  x.f.state.tip = x.longTip;
  await x.worker().processOne();
  assert.equal((await x.status()).state, 'redemption_uncertain');
  x.advance(30_000);
  x.state.expiredDepth = true;
  await x.worker().processOne();
  const expired = await x.status();
  assert.equal(expired.state, 'redemption_failed');
  assert.equal(expired.failure, 'transaction_expired');
  assert.equal(x.state.submissions.length, 2);
});

test('duplicate workers, rate limiting and a read deadline preserve the prepared transaction', async (t) => {
  const x = await fixture(t);
  const peer = openDatabase(x.f.path!);
  t.after(() => peer.close());
  assert.deepEqual((await Promise.all([x.worker().processOne(), x.worker(peer).processOne()])).sort(), [false, true]);
  assert.equal(x.state.submissions.length, 1);
  const id = x.transactionId();
  x.advance(30_000);
  x.state.outage = true;
  await x.worker(peer).processOne();
  assert.equal((await x.status()).state, 'redemption_uncertain');
  x.advance(30_000);
  x.state.outage = false;
  x.state.timeout = true;
  await x.worker().processOne();
  assert.equal((await x.status()).state, 'redemption_uncertain');
  assert.equal(x.transactionId(), id);
  assert.equal(x.state.submissions.length, 1);
});

test('restart between immutable preparation and worker handoff recovers the original CBOR', async (t) => {
  const x = await fixture(t);
  x.f.app.db.exec(`
    CREATE TRIGGER interrupt_redemption_handoff BEFORE UPDATE ON gate_redemptions
    WHEN NEW.state = 'redemption_prepared' BEGIN SELECT RAISE(ABORT, 'interrupted'); END
  `);
  await assert.rejects(x.worker().processOne(), /interrupted/);
  const original = x.dbRow();
  assert.ok(original?.signed_tx);
  assert.equal(x.state.submissions.length, 0);
  x.f.app.db.exec('DROP TRIGGER interrupt_redemption_handoff');
  x.advance(30_001);
  const peer = openDatabase(x.f.path!);
  t.after(() => peer.close());
  await x.worker(peer).processOne();
  assert.equal((await x.status()).state, 'redemption_submitted');
  assert.deepEqual(x.dbRow(), original);
  assert.deepEqual(x.state.submissions, [original.signed_tx]);
  assert.equal(x.mesh.counts.signed, 1);
});

test('a submission waiting for the relayer queue cannot broadcast after its lease expires', async (t) => {
  const x = await fixture(t);
  let release!: () => void;
  const blocker = new Promise<void>((resolve) => { release = resolve; });
  let onMarked!: () => void;
  const marked = new Promise<void>((resolve) => { onMarked = resolve; });
  x.state.afterPrepare = () => {
    void x.queue.enqueue(() => blocker);
    setImmediate(onMarked);
  };
  const processing = x.worker().processOne();
  try {
    await Promise.race([marked, processing.then(() => assert.fail('Submission marker was not reached'))]);
    assert.equal((await x.status()).state, 'redemption_submitting');
    x.advance(30_001);
  } finally {
    release();
  }
  await processing;
  assert.equal(x.state.submissions.length, 0);
  assert.equal(x.mesh.counts.signed, 1);
});
