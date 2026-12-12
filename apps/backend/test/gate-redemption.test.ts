import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import type { GateCheckInConflict, GateCheckInInfo } from '../../../packages/shared-types/gate-checkin.ts';
import { transaction } from '../src/db.ts';
import { createGateRedemption } from '../src/gate-redemption.ts';
import type { PreparedRedemption, RedemptionBinding, TicketRedemptionProvider } from '../src/ticket-redemption.ts';
import { decode, eventTime, gateQrFixture, otherHolder, ticket } from './support/gate-qr-fixture.ts';

const end = Date.parse('2027-01-02T12:00:00Z');
const inclusion = { blockHeight: 102, blockHash: 'ee'.repeat(32) };
const otherTx = '5b'.repeat(32);

function latch() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  return { ready, release };
}

async function fixture(t: TestContext) {
  const f = await gateQrFixture(t, { persistent: true });
  f.grant();
  const qr = await f.qr();
  const reserve = (code = qr) => f.app.request<GateCheckInInfo | GateCheckInConflict>(
    'POST', f.base + '/check-ins', f.scanner, { qr: code, gate: 'north' });
  const result = await reserve();
  assert.equal(result.status, 202);
  assert.ok(result.data.state === 'pending_redemption');
  const checkIn = result.data;
  const path = f.base + '/check-ins/' + checkIn.checkInId;
  const status = async (app = f.app) => {
    const response = await app.request<GateCheckInInfo>('GET', path, f.scanner);
    assert.equal(response.status, 200);
    return response.data;
  };
  const job = (app = f.app) => app.db.prepare('SELECT * FROM gate_redemptions WHERE check_in_id = ?').get(checkIn.checkInId);
  const count = () => f.app.db.prepare('SELECT COUNT(*) AS n FROM gate_checkins').get()?.n;
  const observation = (blockHeight = 101, blockHash = 'ab'.repeat(32)) => ({ blockHeight, blockHash, observedAtUnixMs: f.now() });
  const transactionFor = (binding: RedemptionBinding): PreparedRedemption => ({
    transactionId: createHash('sha256').update(binding.attemptId).digest('hex'),
    submissionRef: 'opaque:' + binding.attemptId, validUntilUnixMs: end + 600_000,
  });
  const calls = { inspect: [] as RedemptionBinding[], prepare: [] as RedemptionBinding[],
    submit: [] as PreparedRedemption[], reconcile: [] as PreparedRedemption[] };
  const confirmed = (binding: RedemptionBinding, { transactionId }: PreparedRedemption) => ({
    state: 'confirmed' as const, binding, transactionId, observation: observation(103, 'bf'.repeat(32)),
    evidence: { transactionId, ...inclusion },
  });
  const overrides: Partial<TicketRedemptionProvider> = {};
  const provider: TicketRedemptionProvider = {
    async inspect(binding, signal) {
      calls.inspect.push(binding);
      return overrides.inspect ? overrides.inspect(binding, signal)
        : { state: 'available', binding, ownerPaymentKeyHash: f.ownership.ownerPaymentKeyHash!, observation: observation() };
    },
    async prepare(binding, point, signal) {
      calls.prepare.push(binding);
      return overrides.prepare ? overrides.prepare(binding, point, signal) : { binding, transaction: transactionFor(binding) };
    },
    async submit(binding, prepared, point, signal) {
      calls.submit.push(prepared);
      return overrides.submit ? overrides.submit(binding, prepared, point, signal)
        : { state: 'submitted', binding, transactionId: prepared.transactionId };
    },
    async reconcile(binding, prepared, signal) {
      calls.reconcile.push(prepared);
      return overrides.reconcile ? overrides.reconcile(binding, prepared, signal) : confirmed(binding, prepared);
    },
  };
  const options = { route: f.gateSessions.route, minimumConfirmations: 2, provider };
  const worker = createGateRedemption(f.app.db, options, f.now);
  return { ...f, reserve, status, path, checkIn, job, count, observation, transactionFor, calls, confirmed, overrides, options, worker, code: qr };
}

test('wired redemption persists before broadcast and independently confirms, with scoped status surviving restart', async (t) => {
  const f = await fixture(t);
  const peer = await f.openPeer(null, f.options);
  assert.deepEqual(await f.status(peer), f.checkIn);
  assert.equal((await peer.request('GET', f.path)).status, 401);
  assert.equal((await peer.request('GET', f.path, f.attendee)).status, 403);
  const south = await peer.signIn('redemption-south@example.test');
  f.grant(south, 'south');
  assert.equal((await peer.request('GET', f.path, south)).status, 404);

  f.overrides.submit = async (binding, prepared, point) => {
    const job = transaction(f.app.db, () => f.job());
    assert.equal(job?.state, 'redemption_submitting');
    assert.equal(job.attempt_id, binding.attemptId);
    assert.equal(job.prepared_tx_id, prepared.transactionId);
    assert.equal(job.submission_ref, prepared.submissionRef);
    assert.equal(job.valid_until, prepared.validUntilUnixMs);
    assert.equal(job.submission_started_at, f.now());
    assert.deepEqual(point, f.observation());
    assert.equal((await f.status()).state, 'redemption_submitting');
    return { state: 'submitted', binding, transactionId: prepared.transactionId };
  };
  assert.equal(await peer.gateRedemption.processOne(), true);
  const binding = f.calls.inspect[0];
  assert.match(binding.attemptId, /^[0-9a-f]{64}$/);
  assert.deepEqual(binding, { attemptId: binding.attemptId, checkInId: f.checkIn.checkInId, ticket, eventId: f.event.id,
    tierId: f.tier.id, ownerPaymentKeyHash: f.ownership.ownerPaymentKeyHash,
    reservedOwnership: { blockHeight: 100, blockHash: f.state.hash, observedAtUnixMs: eventTime } });
  assert.deepEqual(f.calls.prepare, [binding]);
  const prepared = f.transactionFor(binding);
  const submitted = { ...f.checkIn, state: 'redemption_submitted', transactionId: prepared.transactionId,
    submissionStartedAtUnixMs: eventTime };
  assert.deepEqual(await f.status(), submitted);
  assert.equal(await peer.gateRedemption.processOne(), false);
  assert.deepEqual(f.calls.reconcile, []);
  f.state.time += 5_000;
  assert.equal(await peer.gateRedemption.processOne(), true);
  const confirmed = { ...submitted, state: 'redemption_confirmed',
    confirmation: { transactionId: prepared.transactionId, ...inclusion, confirmations: 2 } };
  assert.deepEqual(await f.status(peer), confirmed);
  assert.equal(f.job()?.last_reconciled_at, f.now());
  assert.deepEqual(f.calls.reconcile, [prepared]);
  const beforeQr = { ...f.job() };
  assert.deepEqual((await f.scan(f.code)).data, { state: 'verified_not_admitted' });
  assert.deepEqual({ ...f.job() }, beforeQr);
  assert.deepEqual((await f.reserve()).data, { state: 'reservation_exists', reservation: confirmed });
  assert.equal(f.count(), 1);
  await f.close(peer);
  await f.close();
  const restarted = await f.openPeer(null, f.options);
  assert.deepEqual(await f.status(restarted), confirmed);
  assert.equal(await restarted.gateRedemption.processOne(), false);
  assert.deepEqual(f.calls.submit, [prepared]);
});

test('missing configuration, incorrect network and incorrect policy leave reservations pending and ordinary features available', async (t) => {
  const f = await fixture(t);
  assert.equal(await f.app.gateRedemption.processOne(), false);
  for (const options of [
    { ...f.options, minimumConfirmations: 0 },
    { ...f.options, route: { ...f.options.route, destinationGenesisHash: 'cd'.repeat(32) } },
    { ...f.options, route: { ...f.options.route, policyId: 'ca'.repeat(28) } },
  ]) {
    assert.equal(await createGateRedemption(f.app.db, options, f.now).processOne(), false);
  }
  assert.deepEqual(await f.status(), f.checkIn);
  assert.equal(f.job(), undefined);
  assert.deepEqual(f.calls.inspect, []);
  const session = await f.app.signIn('without-redemption@example.test');
  assert.ok((await f.app.createEvent(session)).id);
});

test('redemption inspection must echo the exact binding and fresh canonical observation before preparing', async (t) => {
  const f = await fixture(t);
  const changes: Partial<RedemptionBinding>[] = [
    { checkInId: otherTx }, { attemptId: otherTx }, { ticket: { ...ticket, assetNameHex: 'ff' } },
    { ticket: { ...ticket, destinationGenesisHash: otherTx } }, { ticket: { ...ticket, policyId: 'ca'.repeat(28) } },
    { eventId: '63d46b34-ae74-44ac-971e-95ebcc19cf4a' }, { tierId: f.event.tiers[0].id },
    { ownerPaymentKeyHash: otherHolder.paymentKeyHash },
  ];
  for (const change of changes) {
    f.overrides.inspect = async (binding) => ({ state: 'available', binding: { ...binding, ...change },
      observation: f.observation(), ownerPaymentKeyHash: binding.ownerPaymentKeyHash });
    assert.equal(await f.worker.processOne(), true);
    assert.equal(f.job()?.failure, 'invalid_evidence');
    f.state.time += 30_000;
  }
  for (const point of [
    { ...f.observation(), observedAtUnixMs: f.now() - 30_001 },
    { ...f.observation(), observedAtUnixMs: f.now() + 120_000 },
    f.observation(99), f.observation(100, otherTx),
  ]) {
    f.overrides.inspect = async (binding) => ({ state: 'available', binding, observation: point,
      ownerPaymentKeyHash: binding.ownerPaymentKeyHash });
    assert.equal(await f.worker.processOne(), true);
    assert.equal(f.job()?.failure, 'stale_observation');
    f.state.time += 30_000;
  }
  f.overrides.inspect = async (binding) => ({ state: 'available', binding, observation: f.observation(101, 'bad'),
    ownerPaymentKeyHash: binding.ownerPaymentKeyHash });
  assert.equal(await f.worker.processOne(), true);
  assert.equal(f.job()?.failure, 'invalid_evidence');
  assert.equal((await f.status()).state, 'pending_redemption');
  assert.deepEqual(f.calls.prepare, []);
  assert.deepEqual(f.calls.submit, []);
});

for (const reason of ['owner_changed', 'ineligible', 'cancelled', 'resale_locked'] as const) {
  test(`redemption cannot prepare when authoritative Cardano inspection reports ${reason}`, async (t) => {
    const f = await fixture(t);
    f.overrides.inspect = async (binding) => reason === 'owner_changed'
      ? { state: 'available', binding, observation: f.observation(), ownerPaymentKeyHash: otherHolder.paymentKeyHash }
      : { state: 'ineligible', binding, observation: f.observation(), reason };
    assert.equal(await f.worker.processOne(), true);
    assert.equal((await f.status()).state, 'redemption_failed');
    assert.equal(f.job()?.failure, reason === 'owner_changed' ? reason : 'ticket_ineligible');
    assert.deepEqual(f.calls.prepare, []);
    assert.deepEqual(f.calls.submit, []);
    assert.equal((await f.reserve()).status, 409);
    assert.equal(f.count(), 1);
  });
}

test('an externally redeemed token is a conflict before preparation and after an uncertain submission', async (t) => {
  const prior = await fixture(t);
  prior.overrides.inspect = async (binding) => ({ state: 'redeemed', binding, observation: prior.observation(103),
    evidence: { ...inclusion, transactionId: otherTx } });
  await prior.worker.processOne();
  assert.equal((await prior.status()).state, 'redemption_conflict');
  assert.equal(prior.job()?.failure, 'external_redemption');
  assert.deepEqual(prior.calls.prepare, []);
  assert.equal((await prior.reserve()).status, 409);

  const later = await fixture(t);
  later.overrides.submit = async (binding, { transactionId }) => ({ state: 'uncertain', binding, transactionId });
  await later.worker.processOne();
  later.state.time += 30_000;
  later.overrides.reconcile = async (binding, tx) => ({ ...later.confirmed(binding, tx), state: 'external_redemption',
    evidence: { ...inclusion, transactionId: otherTx } });
  await later.worker.processOne();
  const status = await later.status();
  assert.equal(status.state, 'redemption_conflict');
  assert.equal(status.confirmation, undefined);
  assert.equal(status.transactionId, later.calls.submit[0].transactionId);
  assert.equal(later.count(), 1);
});

test('a closed local admission window blocks preparation and is rechecked before broadcasting prepared work', async (t) => {
  const closed = await fixture(t);
  closed.state.time = end;
  assert.equal(await closed.worker.processOne(), true);
  assert.deepEqual(closed.calls.inspect, []);
  assert.deepEqual(closed.calls.prepare, []);
  assert.equal(closed.job()?.failure, 'admission_closed');

  const preparing = await fixture(t);
  preparing.state.time = end - 1;
  preparing.overrides.prepare = async (binding) => {
    preparing.state.time = end;
    return { binding, transaction: preparing.transactionFor(binding) };
  };
  assert.equal(await preparing.worker.processOne(), true);
  assert.equal(preparing.job()?.state, 'redemption_failed');
  assert.equal(preparing.job()?.failure, 'admission_closed');
  assert.ok(preparing.job()?.prepared_tx_id);
  assert.deepEqual(preparing.calls.submit, []);
});

test('two connections claim once, and a worker with an expired lease cannot overwrite confirmation after a lost ACK', async (t) => {
  const f = await fixture(t);
  const peer = await f.openPeer(null, f.options);
  const entered = latch();
  const release = latch();
  f.overrides.submit = async (binding, { transactionId }) => {
    entered.release();
    await release.ready;
    return { state: 'submitted', binding, transactionId };
  };
  const first = f.worker.processOne();
  const working = f.job();
  try {
    await Promise.race([entered.ready, first.then(() => assert.fail('worker exited before submission'))]);
    assert.equal(await peer.gateRedemption.processOne(), false);
    f.state.time += 30_000;
    assert.equal(await peer.gateRedemption.processOne(), true);
    assert.equal(f.job()?.state, 'redemption_confirmed');
    assert.equal(f.job()?.attempt_id, working?.attempt_id);
    assert.equal(f.job()?.lease_token, null);
  } finally {
    release.release();
    await first;
  }
  assert.equal(f.job()?.state, 'redemption_confirmed');
  assert.equal(f.calls.prepare.length, 1);
  assert.deepEqual(f.calls.submit, f.calls.reconcile);
  assert.equal(f.count(), 1);
});

test('a stale preparation cannot persist or broadcast after its lease is replaced', async (t) => {
  const f = await fixture(t);
  const peer = await f.openPeer(null, f.options);
  const entered = latch();
  const release = latch();
  f.overrides.prepare = async (binding) => {
    entered.release();
    await release.ready;
    return { binding, transaction: { ...f.transactionFor(binding), transactionId: otherTx } };
  };
  const first = f.worker.processOne();
  try {
    await Promise.race([entered.ready, first.then(() => assert.fail('worker exited before preparation'))]);
    const original = f.job()?.attempt_id;
    f.state.time += 30_000;
    f.overrides.prepare = undefined;
    assert.equal(await peer.gateRedemption.processOne(), true);
    assert.equal(f.job()?.attempt_id, original);
  } finally {
    release.release();
    await first;
  }
  const id = f.transactionFor(f.calls.prepare[0]).transactionId;
  assert.deepEqual(f.calls.prepare.map(({ attemptId }) => attemptId), [f.job()?.attempt_id, f.job()?.attempt_id]);
  assert.deepEqual(f.calls.submit.map(({ transactionId }) => transactionId), [id]);
  assert.equal(f.job()?.prepared_tx_id, id);
});

for (const failingState of ['redemption_prepared', 'redemption_submitting', 'redemption_submitted']) {
  test(`a failed SQLite write at ${failingState} is recoverable without losing the durable submission boundary`, async (t) => {
    const f = await fixture(t);
    f.app.db.exec(`
      CREATE TRIGGER fail_redemption AFTER UPDATE ON gate_redemptions
      WHEN NEW.state = '${failingState}'
      BEGIN SELECT RAISE(FAIL, 'synthetic persistence failure'); END;
    `);
    await assert.rejects(f.worker.processOne(), /synthetic persistence failure/);
    const before = f.job();
    const saved = failingState !== 'redemption_prepared';
    const broadcast = failingState === 'redemption_submitted';
    assert.equal(before?.state, broadcast ? 'redemption_submitting' : saved ? 'redemption_prepared' : 'pending_redemption');
    assert.equal(before?.prepared_tx_id, saved ? f.transactionFor(f.calls.prepare[0]).transactionId : null);
    assert.equal(f.calls.submit.length, broadcast ? 1 : 0);
    f.app.db.exec('DROP TRIGGER fail_redemption');
    await f.close();
    const peer = await f.openPeer(null, f.options);
    assert.equal(await peer.gateRedemption.processOne(), false);
    f.state.time += 30_000;
    if (saved && !broadcast) {
      f.overrides.reconcile = async (binding, { transactionId }) => ({ state: 'safe_to_submit', binding, transactionId,
        observation: f.observation(), ownerPaymentKeyHash: binding.ownerPaymentKeyHash });
    }
    assert.equal(await peer.gateRedemption.processOne(), true);
    const prepared = f.transactionFor(f.calls.prepare[0]);
    assert.equal(f.job(peer)?.attempt_id, before?.attempt_id);
    assert.deepEqual(f.calls.submit, [prepared]);
    assert.deepEqual(f.calls.reconcile, saved ? [prepared] : []);
    assert.equal(f.calls.prepare.length, saved ? 1 : 2);
    assert.equal((await f.status(peer)).state, broadcast ? 'redemption_confirmed' : 'redemption_submitted');
  });
}

test('lost acknowledgement survives restart, absence and outage before a safe exact rebroadcast', async (t) => {
  const f = await fixture(t);
  f.overrides.submit = async () => { throw new Error('sensitive provider payload'); };
  await f.worker.processOne();
  const prepared = f.calls.submit[0];
  const uncertain = await f.status();
  assert.equal(uncertain.state, 'redemption_uncertain');
  assert.equal(uncertain.failure, 'submission_unknown');
  assert.equal(uncertain.transactionId, prepared.transactionId);
  assert.ok(!JSON.stringify({ uncertain, logs: f.app.logs, row: f.job() }).includes('sensitive provider payload'));
  assert.equal((await f.reserve()).status, 409);
  await f.close();

  const peer = await f.openPeer(null, f.options);
  f.state.time += 30_000;
  f.overrides.reconcile = async (binding, { transactionId }) => ({ state: 'not_visible', binding, transactionId, observation: f.observation() });
  await peer.gateRedemption.processOne();
  assert.deepEqual(await f.status(peer), uncertain);
  assert.deepEqual(f.calls.submit, [prepared]);
  f.overrides.reconcile = async () => { throw new Error('network unavailable'); };
  f.state.time += 30_000;
  await peer.gateRedemption.processOne();
  assert.equal(f.job(peer)?.failure, 'provider_unavailable');
  assert.deepEqual(f.calls.submit, [prepared]);

  f.overrides.reconcile = async (binding, { transactionId }) => ({ state: 'safe_to_submit', binding, transactionId,
    observation: f.observation(), ownerPaymentKeyHash: binding.ownerPaymentKeyHash });
  f.overrides.submit = undefined;
  f.state.time += 30_000;
  await peer.gateRedemption.processOne();
  assert.deepEqual(f.calls.submit, [prepared, prepared]);
  assert.equal(f.calls.prepare.length, 1);
  assert.equal(f.job(peer)?.submission_started_at, eventTime);
  f.state.time += 5_000;
  f.overrides.reconcile = undefined;
  await peer.gateRedemption.processOne();
  assert.equal((await f.status(peer)).state, 'redemption_confirmed');
  assert.deepEqual(f.calls.reconcile, [prepared, prepared, prepared, prepared]);
});

test('submission and reconciliation timeouts abort the provider and preserve the transaction identity', async (t) => {
  const f = await fixture(t);
  let aborted = 0;
  const hang = (_binding: RedemptionBinding, _transaction: PreparedRedemption, signal: AbortSignal): Promise<never> =>
    new Promise(() => signal.addEventListener('abort', () => { aborted++; }, { once: true }));
  f.overrides.submit = (binding, { transactionId }, _point, signal) =>
    new Promise((resolve) => signal.addEventListener('abort', () => {
      aborted++;
      resolve({ state: 'submitted', binding, transactionId });
    }, { once: true }));
  f.overrides.reconcile = hang;
  await f.worker.processOne();
  assert.equal(aborted, 1);
  assert.equal(f.job()?.state, 'redemption_uncertain');
  assert.equal(f.job()?.failure, 'submission_unknown');
  f.state.time += 30_000;
  await f.worker.processOne();
  assert.equal(aborted, 2);
  assert.equal(f.job()?.state, 'redemption_uncertain');
  assert.equal(f.job()?.failure, 'provider_unavailable');
  assert.deepEqual(f.calls.submit, f.calls.reconcile);
  assert.equal(f.calls.prepare.length, 1);
});

test('only fresh, consistent evidence for the stored transaction at sufficient depth can confirm', async (t) => {
  const f = await fixture(t);
  await f.worker.processOne();
  type Evidence = ReturnType<typeof f.confirmed>;
  const changes: [(result: Evidence) => Partial<Evidence>, string, number?][] = [
    [() => ({ transactionId: otherTx }), 'invalid_evidence'],
    [() => ({ evidence: { ...inclusion, transactionId: otherTx } }), 'invalid_evidence'],
    [(reading) => ({ binding: { ...reading.binding, tierId: f.event.tiers[0].id } }), 'invalid_evidence'],
    [() => ({ observation: f.observation(100) }), 'stale_observation'],
    [() => ({ observation: f.observation(101, otherTx) }), 'stale_observation'],
    [() => ({ observation: { ...f.observation(103), observedAtUnixMs: eventTime - 1 } }), 'stale_observation'],
    [() => ({ observation: f.observation(102, otherTx) }), 'invalid_evidence'],
    [() => ({ observation: f.observation(102, inclusion.blockHash) }), 'insufficient_confirmations', 5_000],
    [() => ({ observation: f.observation(102, otherTx) }), 'stale_observation'],
    [(reading) => ({ evidence: { ...reading.evidence, blockHash: otherTx } }), 'invalid_evidence'],
  ];
  f.state.time += 5_000;
  for (const [change, failure, delay] of changes) {
    f.overrides.reconcile = async (binding, tx) => {
      const reading = f.confirmed(binding, tx);
      return { ...reading, ...change(reading) };
    };
    assert.equal(await f.worker.processOne(), true);
    const status = await f.status();
    assert.equal(status.state, 'redemption_uncertain');
    assert.equal(status.failure, failure);
    assert.equal(status.confirmation, undefined);
    f.state.time += delay ?? 30_000;
  }
  f.overrides.reconcile = undefined;
  assert.equal(await f.worker.processOne(), true);
  assert.equal((await f.status()).confirmation?.transactionId, f.calls.submit[0].transactionId);
  assert.equal(f.calls.submit.length, 1);
});

test('reconciliation can confirm after attendee logout, QR and gate-session expiry, and event end', async (t) => {
  const f = await fixture(t);
  await f.worker.processOne();
  assert.equal((await f.app.request('POST', '/auth/logout', f.attendee)).status, 204);
  f.state.time = end;
  assert.ok(f.now() > decode(f.code).expiresAtUnixMs && f.now() > f.session.expiresAtUnixMs);
  assert.equal(f.app.db.prepare('SELECT COUNT(*) AS n FROM gate_sessions').get()?.n, 0);
  f.overrides.reconcile = async (binding, { transactionId }) => ({ state: 'safe_to_submit', binding, transactionId,
    observation: f.observation(), ownerPaymentKeyHash: binding.ownerPaymentKeyHash });
  assert.equal(await f.worker.processOne(), true);
  assert.equal(f.job()?.state, 'redemption_uncertain');
  assert.equal(f.job()?.failure, 'admission_closed');
  f.state.time += 30_000;
  f.overrides.reconcile = undefined;
  assert.equal(await f.worker.processOne(), true);
  assert.equal((await f.status()).state, 'redemption_confirmed');
  assert.equal(f.calls.submit.length, 1);
});

test('expired transactions cannot be resent and authoritative terminal failure keeps duplicate protection', async (t) => {
  const f = await fixture(t);
  f.overrides.prepare = async (binding) => ({ binding,
    transaction: { ...f.transactionFor(binding), validUntilUnixMs: f.now() + 5_000 } });
  await f.worker.processOne();
  const prepared = f.calls.submit[0];
  f.state.time += 5_000;
  f.overrides.reconcile = async (binding, { transactionId }) => ({ state: 'safe_to_submit', binding, transactionId,
    observation: f.observation(), ownerPaymentKeyHash: binding.ownerPaymentKeyHash });
  assert.equal(await f.worker.processOne(), true);
  assert.equal(f.job()?.state, 'redemption_uncertain');
  assert.equal(f.job()?.failure, 'transaction_expired');
  assert.deepEqual(f.calls.submit, [prepared]);
  f.state.time += 30_000;
  f.overrides.reconcile = async (binding, { transactionId }) => ({ state: 'terminal_failure', binding, transactionId,
    observation: f.observation(), reason: 'transaction_expired' });
  assert.equal(await f.worker.processOne(), true);
  assert.equal((await f.status()).state, 'redemption_failed');
  assert.equal((await f.reserve(await f.qr())).status, 409);
  assert.equal(f.count(), 1);
  assert.equal(f.job()?.prepared_tx_id, prepared.transactionId);
  assert.equal(await f.worker.processOne(), false);
  assert.equal(f.calls.prepare.length, 1);
});
