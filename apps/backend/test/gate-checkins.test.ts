import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { encodeGateQr, GATE_QR_SLOT_MS } from '../../../packages/sdk/gate-qr.ts';
import type { GateCheckInConflict, GateCheckInInfo } from '../../../packages/shared-types/gate-checkin.ts';
import vector from '../../../tests/gate-qr-v1.fixture.json' with { type: 'json' };
import { openDatabase, transaction } from '../src/db.ts';
import { createGateCheckIns } from '../src/gate-checkins.ts';
import { createGateQrValidator } from '../src/gate-qr.ts';
import { createGateSessions } from '../src/gate-sessions.ts';
import { createStaff } from '../src/staff.ts';
import { decode, eventTime, gateQrFixture, otherHolder, signed, ticket } from './support/gate-qr-fixture.ts';
import { origin, type purchaseFixture, type Session } from './support/purchase-fixture.ts';

type AppFixture = Awaited<ReturnType<typeof purchaseFixture>>;
type ResponseBody = (GateCheckInInfo | GateCheckInConflict) & { error?: { code: string } };

function reserve(app: AppFixture, base: string, qr: string, scanner: Session, gate: string | null = 'north') {
  return app.request<ResponseBody>('POST', `${base}/check-ins`, scanner, gate === null ? { qr } : { qr, gate });
}

function lookup(app: AppFixture, base: string, id: string, scanner: Session) {
  return app.request<ResponseBody>('GET', `${base}/check-ins/${id}`, scanner);
}

function pending(response: { status: number; data: ResponseBody }) {
  assert.equal(response.status, 202);
  assert.ok(response.data.state === 'pending_redemption');
  return response.data;
}

function count(app: AppFixture) {
  return app.db.prepare('SELECT COUNT(*) AS n FROM gate_checkins').get()?.n;
}

function latch() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  return { ready, release };
}

for (const student of [false, true]) {
  test(`a ${student ? 'student' : 'general'} ticket creates a pending reservation with exact verified audit bindings`, async (t) => {
    const f = await gateQrFixture(t, { student });
    f.grant();
    const qr = await f.qr();
    const scanner = student ? f.owner : f.scanner;
    const gate = student ? null : 'north';
    const result = pending(await reserve(f.app, f.base, qr, scanner, gate));
    assert.equal(f.tier.studentOnly, student);
    assert.match(result.checkInId, /^[0-9a-f]{64}$/);
    assert.deepEqual(result, { state: 'pending_redemption', checkInId: result.checkInId, eventId: f.event.id,
      tierId: f.tier.id, gate, createdAtUnixMs: eventTime });
    assert.deepEqual({ ...f.app.db.prepare('SELECT * FROM gate_checkins').get() }, {
      id: result.checkInId, destination_genesis_hash: ticket.destinationGenesisHash, policy_id: ticket.policyId,
      asset_name_hex: ticket.assetNameHex, event_id: f.event.id, tier_id: f.tier.id, gate,
      scanner_user_id: f.userId(scanner), gate_session_id: f.session.gateSessionId,
      owner_payment_key_hash: f.ownership.ownerPaymentKeyHash, ownership_block_height: 100,
      ownership_block_hash: f.state.hash, ownership_observed_at: eventTime, created_at: eventTime, state: 'pending_redemption',
    });
    assert.deepEqual((await lookup(f.app, f.base, result.checkInId, f.owner)).data, result);
    assert.equal(f.state.calls, 3);
    assert.ok(!JSON.stringify(f.app.logs).includes(qr));
  });
}

test('early doors allow a verified scan for one confirmed event without changing its signed schedule', async t => {
  const f = await gateQrFixture(t, { student: true });
  const { db } = f.app;
  const startsAt = new Date(eventTime + 3_600_000).toISOString();
  const admissionOpensAt = new Date(eventTime).toISOString();
  assert.equal((await f.app.request('PATCH', f.base, f.owner, { startsAt })).status, 200);
  db.prepare(`INSERT INTO event_registration_jobs(event_id,owner_id,address_hex,organizer_pkh,settings_hash,
    needs_midnight,phase,next_attempt_at,created_at,updated_at) VALUES (?,?,?,?,?,1,'requested',?,?,?)`)
    .run(f.event.id, f.userId(f.owner), '60' + '54'.repeat(28), '54'.repeat(28), 'af'.repeat(32), eventTime, eventTime, eventTime);
  db.prepare('INSERT INTO gate_openings VALUES (?,?)').run(f.event.id, admissionOpensAt);
  const read = async () => (await f.app.request<{ startsAt: string; admissionOpensAt?: string }>('GET', f.base, f.owner)).data;
  assert.equal((await read()).admissionOpensAt, undefined);
  db.prepare("UPDATE event_registration_jobs SET phase='confirmed' WHERE event_id=?").run(f.event.id);
  assert.equal((await read()).admissionOpensAt, admissionOpensAt);
  assert.equal((await read()).startsAt, startsAt);
  assert.equal((await f.app.request('PATCH', f.base, f.owner, { admissionOpensAt })).status, 400);
  assert.equal((await f.app.request('PATCH', f.base, f.owner, { startsAt: admissionOpensAt })).status, 409);
  const other = await f.app.createEvent(f.owner, 'Other event');
  assert.equal(db.prepare('SELECT starts_at FROM gate_windows WHERE id=?').get(other.id)?.starts_at, '2027-01-02T10:00:00.000Z');
  f.grant();
  const qr = await f.render(await f.activate());
  assert.equal((await f.scan(qr)).data.state, 'verified_not_admitted');
  pending(await reserve(f.app, f.base, qr, f.scanner));
  assert.equal((await reserve(f.app, f.base, qr, f.scanner)).data.state, 'reservation_exists');
  assert.equal(count(f.app), 1);
});

test('same code, later slot and replacement session all recover the original reservation', async (t) => {
  const f = await gateQrFixture(t);
  f.grant();
  const first = await f.qr();
  const booked = pending(await reserve(f.app, f.base, first, f.scanner));
  const replay = await reserve(f.app, f.base, first, f.scanner);
  assert.equal(replay.status, 409);
  assert.deepEqual(replay.data, { state: 'reservation_exists', reservation: booked });
  f.state.time += GATE_QR_SLOT_MS;
  assert.equal((await reserve(f.app, f.base, first, f.scanner)).data.error?.code, 'GATE_QR_EXPIRED');
  const second = await f.qr();
  assert.notEqual(second, first);
  assert.deepEqual((await reserve(f.app, f.base, second, f.scanner)).data, replay.data);
  const replacement = await f.activate();
  assert.notEqual(replacement.gateSessionId, f.session.gateSessionId);
  assert.equal((await reserve(f.app, f.base, second, f.scanner)).data.error?.code, 'GATE_SESSION_INACTIVE');
  const newCode = await f.render(replacement);
  assert.deepEqual((await reserve(f.app, f.base, newCode, f.scanner)).data, replay.data);
  assert.equal(f.app.db.prepare('SELECT gate_session_id FROM gate_checkins').get()?.gate_session_id, f.session.gateSessionId);
  assert.equal(count(f.app), 1);
  assert.equal(f.state.calls, 8);
});

test('two scanners on different gates and database connections race to one reservation', async (t) => {
  const f = await gateQrFixture(t, { persistent: true });
  f.grant();
  const south = await f.app.signIn('qr-south@example.test');
  f.grant(south, 'south');
  const peer = await f.openPeer();
  assert.notEqual(f.app.db, peer.db);
  const qr = await f.qr();
  const entered = latch();
  const proceed = latch();
  let reads = 0;
  f.state.override = async (requested) => {
    if (++reads === 2) entered.release();
    await proceed.ready;
    return f.read(requested);
  };
  const northWork = reserve(f.app, f.base, qr, f.scanner);
  const southWork = reserve(peer, f.base, qr, south, 'south');
  try {
    await Promise.race([entered.ready, ...[northWork, southWork].map(async (work) =>
      assert.fail(`Reservation completed before both reads: ${(await work).status}`))]);
    assert.equal(transaction(f.app.db, () => count(f.app)), 0);
    assert.equal(transaction(peer.db, () => count(peer)), 0);
  } finally { proceed.release(); }
  const results = await Promise.all([northWork, southWork]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [202, 409]);
  const index = results.findIndex(({ status }) => status === 202);
  const winner = pending(results[index]);
  const winningScanner = index === 0 ? f.scanner : south;
  const otherScanner = index === 0 ? south : f.scanner;
  assert.equal(winner.gate, index === 0 ? 'north' : 'south');
  assert.deepEqual(results[1 - index].data, { state: 'reservation_exists' });
  assert.equal(count(f.app), 1);
  assert.equal(count(peer), 1);
  assert.equal(peer.db.prepare('SELECT scanner_user_id FROM gate_checkins').get()?.scanner_user_id, f.userId(winningScanner));
  assert.equal((await lookup(peer, f.base, winner.checkInId, otherScanner)).status, 404);
  assert.deepEqual((await lookup(peer, f.base, winner.checkInId, f.owner)).data, winner);
});

test('ambiguous response recovery survives restart, gate-session expiry and attendee logout', async (t) => {
  const f = await gateQrFixture(t, { persistent: true });
  f.grant();
  // Discard the POST outcome, as a scanner would after losing the HTTP response.
  await reserve(f.app, f.base, await f.qr(), f.scanner);
  await f.close();
  const reopened = await f.openPeer();
  f.state.time = f.session.expiresAtUnixMs;
  const replacement = await f.activate(reopened);
  assert.equal(reopened.db.prepare('SELECT COUNT(*) AS n FROM gate_sessions WHERE id = ?').get(f.session.gateSessionId)?.n, 0);
  const conflict = await reserve(reopened, f.base, await f.render(replacement), f.scanner);
  assert.equal(conflict.status, 409);
  assert.ok(conflict.data.state === 'reservation_exists' && conflict.data.reservation);
  const original = conflict.data.reservation;
  assert.equal(original.createdAtUnixMs, eventTime);
  assert.equal((await reopened.request('POST', '/auth/logout', f.attendee)).status, 204);
  assert.equal(reopened.db.prepare('SELECT COUNT(*) AS n FROM gate_sessions').get()?.n, 0);
  assert.equal(count(reopened), 1);
  await f.close(reopened);

  const readOnlyProvider = await f.openPeer(null);
  const recovered = await lookup(readOnlyProvider, f.base, original.checkInId, f.scanner);
  assert.equal(recovered.status, 200);
  assert.deepEqual(recovered.data, original);
  await f.close(readOnlyProvider);

  const restarted = await f.openPeer();
  const login = await restarted.signIn('qr-attendee@example.test');
  const next = await f.activate(restarted, ticket, login);
  assert.deepEqual((await reserve(restarted, f.base, await f.render(next), f.scanner)).data, conflict.data);
  assert.equal(count(restarted), 1);
});

test('identical asset bytes under different policies or networks yield distinct reservations', async (t) => {
  const f = await gateQrFixture(t, { persistent: true });
  const first = pending(await reserve(f.app, f.base, await f.qr(), f.owner, null));
  for (const route of [{ ...ticket, policyId: 'bd'.repeat(28) }, { ...ticket, destinationGenesisHash: 'ce'.repeat(32) }]) {
    const { destinationGenesisHash, policyId, assetNameHex } = route;
    const peer = await f.openPeer({ ...f.gateSessions, route: { destinationGenesisHash, policyId } });
    f.state.override = async (requested) => {
      assert.deepEqual(requested, route);
      return { ...f.ownership, ticket: route, observation: { blockHeight: f.state.height, blockHash: f.state.hash,
        observedAtUnixMs: f.now() } };
    };
    const activation = await f.activate(peer, route);
    const next = pending(await reserve(peer, f.base, await f.render(activation), f.owner, null));
    assert.notEqual(next.checkInId, first.checkInId);
    assert.equal(peer.db.prepare(`
      SELECT id FROM gate_checkins WHERE destination_genesis_hash = ? AND policy_id = ? AND asset_name_hex = ?
    `).get(destinationGenesisHash, policyId, assetNameHex)?.id, next.checkInId);
    await f.close(peer);
  }
  assert.equal(count(f.app), 3);
});

test('status and duplicate visibility are scoped to the reservation event and recorded gate', async (t) => {
  const f = await gateQrFixture(t);
  f.grant();
  const first = pending(await reserve(f.app, f.base, await f.qr(), f.scanner));
  const outsider = await f.app.signIn('qr-outsider@example.test');
  assert.equal((await lookup(f.app, f.base, first.checkInId, outsider)).data.error?.code, 'SCANNER_FORBIDDEN');
  f.grant(outsider, null, 'registration');
  assert.equal((await lookup(f.app, f.base, first.checkInId, outsider)).status, 403);
  f.grant(outsider, 'south');
  assert.equal((await lookup(f.app, f.base, first.checkInId, outsider)).data.error?.code, 'GATE_CHECK_IN_NOT_FOUND');
  f.grant(outsider, null);
  assert.deepEqual((await lookup(f.app, f.base, first.checkInId, outsider)).data, first);
  assert.equal((await f.revokeScanner()).status, 204);
  assert.equal((await lookup(f.app, f.base, first.checkInId, f.scanner)).status, 403);

  const other = await f.app.createEvent(f.owner);
  const otherBase = `/events/${other.id}`;
  assert.equal((await lookup(f.app, otherBase, first.checkInId, f.owner)).status, 404);
  assert.equal((await lookup(f.app, f.base, 'malformed', f.owner)).status, 400);
  // Simulate an authoritative reassignment of the same asset to another local event.
  f.state.height++;
  f.state.hash = 'bb'.repeat(32);
  f.ownership = { ...f.ownership, eventId: other.id, tierId: other.tiers[1].id };
  const newSession = await f.activate(f.app, ticket, f.attendee, other.id);
  const reassigned = await f.render(newSession);
  const denied = await reserve(f.app, otherBase, reassigned, f.owner, null);
  assert.equal(denied.status, 409);
  assert.deepEqual(denied.data, { state: 'reservation_exists' });
  assert.equal(count(f.app), 1);
});

test('write failure after SQLite stages the row rolls back the reservation and permits a validated retry', async (t) => {
  const f = await gateQrFixture(t);
  f.grant();
  const qr = await f.qr();
  f.app.db.exec(`
    CREATE TRIGGER fail_check_in AFTER INSERT ON gate_checkins
    BEGIN SELECT RAISE(FAIL, 'synthetic failure after insert'); END;
  `);
  assert.equal((await reserve(f.app, f.base, qr, f.scanner)).status, 500);
  assert.equal(count(f.app), 0);
  f.app.db.exec('DROP TRIGGER fail_check_in');
  assert.equal((await reserve(f.app, f.base, qr, f.scanner)).status, 202);
  assert.equal(count(f.app), 1);
});

test('request authenticity, scanner assignment and exact signed QR are required before any reservation', async (t) => {
  const f = await gateQrFixture(t);
  const qr = await f.qr();
  const post = f.base + '/check-ins';
  const body = { qr, gate: 'north' };
  assert.equal((await f.app.request('POST', post, undefined, body)).status, 401);
  assert.equal((await reserve(f.app, f.base, qr, f.scanner)).data.error?.code, 'SCANNER_FORBIDDEN');
  f.grant();
  assert.equal((await reserve(f.app, f.base, qr, f.scanner, null)).data.error?.code, 'SCANNER_GATE_REQUIRED');
  assert.equal((await reserve(f.app, f.base, qr, f.scanner, 'south')).data.error?.code, 'SCANNER_FORBIDDEN');
  assert.equal((await reserve(f.app, f.base, qr, { ...f.scanner, csrf: '' })).data.error?.code, 'CSRF_INVALID');
  assert.equal((await f.app.request('POST', post, f.scanner, body, 'https://other.example')).data.error?.code, 'ORIGIN_FORBIDDEN');
  assert.equal((await f.app.request('POST', post, f.scanner, { state: 'verified_not_admitted' })).status, 400);
  const payload = decode(qr);
  const last = payload.signature.endsWith('00') ? 'ff' : '00';
  const tampered = encodeGateQr({ ...payload, signature: payload.signature.slice(0, -2) + last });
  assert.equal((await reserve(f.app, f.base, tampered, f.scanner)).data.error?.code, 'GATE_QR_SIGNATURE_INVALID');
  const other = await f.app.createEvent(f.owner);
  assert.equal((await reserve(f.app, `/events/${other.id}`, qr, f.owner, null)).data.error?.code, 'GATE_QR_SCOPE_MISMATCH');
  f.state.time = payload.expiresAtUnixMs;
  assert.equal((await reserve(f.app, f.base, qr, f.scanner)).status, 410);
  assert.equal(f.state.calls, 2);
  assert.equal(count(f.app), 0);
});

test('reservation fails closed on changed owner, wrong tier and ineligible, missing or stale Cardano state', async (t) => {
  const f = await gateQrFixture(t);
  f.grant();
  const qr = await f.qr();
  const submit = () => reserve(f.app, f.base, qr, f.scanner);
  const original = f.ownership;
  f.ownership = { ...original, ownerPaymentKeyHash: otherHolder.paymentKeyHash };
  assert.equal((await submit()).data.error?.code, 'GATE_TICKET_OWNER_CHANGED');
  f.ownership = { ...original, tierId: f.event.tiers[0].id };
  assert.equal((await submit()).data.error?.code, 'GATE_TICKET_SCOPE_MISMATCH');
  f.ownership = { ...original, ticket: { ...ticket, policyId: 'bd'.repeat(28) } };
  assert.equal((await submit()).data.error?.code, 'GATE_OWNERSHIP_INVALID');
  for (const status of ['redeemed', 'cancelled', 'resale_locked'] as const) {
    f.ownership = { ...original, status };
    assert.equal((await submit()).data.error?.code, 'GATE_TICKET_INELIGIBLE');
  }
  f.ownership = original;
  f.state.override = async () => ({ ...original, observation: {
    blockHeight: f.state.height, blockHash: f.state.hash, observedAtUnixMs: f.now() - 30_001,
  } });
  assert.equal((await submit()).data.error?.code, 'GATE_OWNERSHIP_STALE');
  f.state.override = async () => ({ state: 'unavailable' });
  assert.equal((await submit()).data.error?.code, 'GATE_OWNERSHIP_UNAVAILABLE');
  let aborted = false;
  f.state.override = async (_ticket, signal) => new Promise(() => {
    signal.addEventListener('abort', () => { aborted = true; }, { once: true });
  });
  assert.equal((await submit()).status, 503);
  assert.ok(aborted);
  assert.equal(count(f.app), 0);
});

test('the check-in endpoint fails closed without a configured Cardano provider', async (t) => {
  const f = await gateQrFixture(t, { enabled: false });
  const qr = signed({ ...decode(vector.qr), eventId: f.event.id, timeSlot: Math.floor(f.now() / GATE_QR_SLOT_MS),
    expiresAtUnixMs: f.now() + GATE_QR_SLOT_MS });
  const result = await reserve(f.app, f.base, qr, f.owner, null);
  assert.equal(result.status, 503);
  assert.equal(result.data.error?.code, 'GATE_OWNERSHIP_UNAVAILABLE');
  assert.equal(count(f.app), 0);
});

test('expiry, login and scanner authorization are checked after asynchronous ownership reads', async (t) => {
  const f = await gateQrFixture(t);
  f.grant();
  const qr = await f.qr();
  const submit = () => reserve(f.app, f.base, qr, f.scanner);
  f.state.override = async (requested) => {
    f.state.time = decode(qr).expiresAtUnixMs;
    return f.read(requested);
  };
  assert.equal((await submit()).data.error?.code, 'GATE_QR_EXPIRED');
  f.state.time = eventTime;

  f.state.override = async (requested) => {
    assert.equal((await f.revokeScanner()).status, 204);
    return f.read(requested);
  };
  assert.equal((await submit()).data.error?.code, 'SCANNER_FORBIDDEN');
  f.grant();

  const tokenHash = f.tokenHash(f.scanner);
  const expires = Number(f.app.db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(tokenHash)?.expires_at);
  f.state.override = async (requested) => {
    f.app.db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(f.now(), tokenHash);
    return f.read(requested);
  };
  assert.equal((await submit()).status, 401);
  f.app.db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(expires, tokenHash);

  f.state.override = async (requested) => {
    assert.equal((await f.app.request('DELETE', `${f.base}/gate-sessions/${f.session.gateSessionId}`, f.attendee)).status, 204);
    return f.read(requested);
  };
  assert.equal((await submit()).data.error?.code, 'GATE_SESSION_INACTIVE');
  f.state.override = undefined;
  const replacement = await f.activate();
  await f.activate();
  assert.equal((await reserve(f.app, f.base, await f.render(replacement), f.scanner)).data.error?.code, 'GATE_SESSION_INACTIVE');
  assert.equal(count(f.app), 0);
});

test('transaction rechecks expiry, observation freshness and permissions even after QR validation finishes', async (t) => {
  const f = await gateQrFixture(t);
  f.grant();
  const qr = await f.qr();
  const staff = createStaff(f.app.db, { async sendOtp() {}, async sendInvitation() {} }, f.now);
  const gateQr = createGateQrValidator(createGateSessions(f.app.db, f.now, f.gateSessions), staff, f.now);
  let afterValidation = async () => {};
  const checkIns = createGateCheckIns(f.app.db, staff, {
    async validate(...args) {
      const verified = await gateQr.validate(...args);
      await afterValidation();
      return verified;
    },
  });
  const submit = () => checkIns.reserve(f.event.id, 'north', qr, () => f.userId(f.scanner));
  afterValidation = async () => { f.state.time = decode(qr).expiresAtUnixMs; };
  await assert.rejects(submit(), { code: 'GATE_QR_EXPIRED' });

  f.state.time = eventTime;
  f.state.override = async () => ({ ...f.ownership, observation: {
    blockHeight: f.state.height, blockHash: f.state.hash, observedAtUnixMs: eventTime - 29_999,
  } });
  afterValidation = async () => { f.state.time += 2; };
  await assert.rejects(submit(), { code: 'GATE_OWNERSHIP_STALE' });

  f.state.time = eventTime;
  f.state.override = undefined;
  afterValidation = async () => { assert.equal((await f.revokeScanner()).status, 204); };
  await assert.rejects(submit(), { code: 'SCANNER_FORBIDDEN' });
  assert.equal(count(f.app), 0);
});

test('check-in quota runs before QR and ownership verification', async (t) => {
  const f = await gateQrFixture(t);
  f.grant();
  const qr = await f.qr();
  for (let i = 0; i < 30; i++) assert.equal((await reserve(f.app, f.base, 'bad QR', f.scanner)).data.error?.code, 'GATE_QR_INVALID');
  const blocked = await reserve(f.app, f.base, qr, f.scanner);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.data.error?.code, 'GATE_CHECK_IN_RATE_LIMITED');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  f.app.db.prepare("UPDATE rate_limits SET count = 180 WHERE bucket = 'gate-check-in-reserve-ip'").run();
  assert.equal((await f.app.request('POST', `${f.base}/check-ins`, f.owner, { qr }, origin,
    { 'X-Forwarded-For': '203.0.113.83' })).status, 429);
  for (let i = 0; i < 60; i++) assert.equal((await lookup(f.app, f.base, 'a0'.repeat(32), f.scanner)).status, 404);
  assert.equal((await lookup(f.app, f.base, 'a0'.repeat(32), f.scanner)).data.error?.code, 'GATE_CHECK_IN_RATE_LIMITED');
  assert.equal(f.state.calls, 2);
  assert.equal(count(f.app), 0);
});

test('validation remains read-only before and after check-in and all successful lifecycle responses stay pending', async (t) => {
  const f = await gateQrFixture(t);
  f.grant();
  const qr = await f.qr();
  for (let i = 0; i < 2; i++) assert.deepEqual((await f.scan(qr)).data, { state: 'verified_not_admitted' });
  assert.equal(count(f.app), 0);
  const booked = pending(await reserve(f.app, f.base, qr, f.scanner));
  const before = { ...f.app.db.prepare('SELECT * FROM gate_checkins').get() };
  assert.deepEqual((await f.scan(qr)).data, { state: 'verified_not_admitted' });
  assert.deepEqual({ ...f.app.db.prepare('SELECT * FROM gate_checkins').get() }, before);
  assert.deepEqual((await lookup(f.app, f.base, booked.checkInId, f.scanner)).data, booked);
  assert.deepEqual((await reserve(f.app, f.base, qr, f.scanner)).data, { state: 'reservation_exists', reservation: booked });
  assert.equal(count(f.app), 1);
});

for (const previousVersion of [7, 8]) test(`upgrading from migration 00${previousVersion} preserves existing gate and account data`, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), `portkey-checkin-v${previousVersion}-`));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = join(dir, 'previous.sqlite');
  const prior = new DatabaseSync(filename);
  const tables = ['users', 'organiser_profiles', 'sessions', 'events', 'ticket_tiers', 'gate_sessions'];
  if (previousVersion === 8) tables.push('gate_checkins');
  const existingRows = (db: DatabaseSync) => tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all());
  let previousRows;
  try {
    prior.exec('PRAGMA foreign_keys=ON; CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT');
    const migrations = ['001_initial.sql', '002_indexes.sql', '003_student_credentials.sql', '004_purchase_relay.sql',
      '005_event_registration.sql', '006_wallet_challenges.sql', '007_gate_sessions.sql', '008_gate_checkins.sql'];
    for (const [index, name] of migrations.slice(0, previousVersion).entries()) {
      prior.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
      prior.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(index + 1, name);
    }
    const ownerId = '63d46b34-ae74-44ac-971e-95ebcc19cf4a';
    const login = '12'.repeat(32);
    const eventId = 'd2208031-4d36-4f04-9126-2675c9b9f94d';
    const tierId = '66b7692f-212a-4cc3-a4c0-01f79cb42523';
    prior.prepare('INSERT INTO users VALUES (?, ?, ?)').run(ownerId, 'migration@example.test', eventTime);
    prior.prepare('INSERT INTO organiser_profiles VALUES (?, ?, ?)').run(ownerId, 'Migration test', eventTime);
    prior.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(login, ownerId, eventTime + 900_000);
    prior.prepare(`
      INSERT INTO events (id,owner_id,title,description,venue,city,category,starts_at,ends_at,time_zone,
        visibility,resale_cap_bps,royalty_bps,created_at,updated_at)
      VALUES (?,?,'Migration test','Migration test','Campus','Colombo','Campus',?,?,'UTC','draft',10000,0,?,?)
    `).run(eventId, ownerId, '2027-01-02T10:00:00.000Z', '2027-01-02T12:00:00.000Z', eventTime, eventTime);
    prior.prepare("INSERT INTO ticket_tiers VALUES (?, ?, 0, 'General', 1, 20, 0)").run(tierId, eventId);
    prior.prepare(`
      INSERT INTO gate_sessions (id,destination_genesis_hash,policy_id,asset_name_hex,event_id,tier_id,owner_payment_key_hash,
        temporary_public_key,session_hash,created_at,expires_at,ownership_block_height,ownership_block_hash,ownership_observed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run('34'.repeat(32), ticket.destinationGenesisHash, ticket.policyId, ticket.assetNameHex, eventId, tierId,
      otherHolder.paymentKeyHash, vector.temporaryPublicKeyHex, login, eventTime, eventTime + 900_000, 50, 'ab'.repeat(32), eventTime);
    if (previousVersion === 8) {
      prior.prepare(`
        INSERT INTO gate_checkins (id, destination_genesis_hash, policy_id, asset_name_hex, event_id, tier_id, gate, scanner_user_id,
          gate_session_id, owner_payment_key_hash, ownership_block_height, ownership_block_hash, ownership_observed_at, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run('56'.repeat(32), ticket.destinationGenesisHash, ticket.policyId, ticket.assetNameHex, eventId, tierId, 'north', ownerId,
        '34'.repeat(32), otherHolder.paymentKeyHash, 50, 'ab'.repeat(32), eventTime, eventTime);
    }
    previousRows = existingRows(prior);
    // Migration 013 adds presentation defaults without changing any existing event values.
    Object.assign(previousRows[tables.indexOf('events')][0], { poster: null, doors_note: '' });
  } finally { prior.close(); }

  const upgraded = openDatabase(filename);
  try {
    assert.equal(upgraded.prepare('SELECT name FROM schema_migrations WHERE version = 8').get()?.name, '008_gate_checkins.sql');
    assert.equal(upgraded.prepare('SELECT name FROM schema_migrations WHERE version = 9').get()?.name, '009_gate_redemption.sql');
    assert.deepEqual(existingRows(upgraded), previousRows);
    assert.equal(upgraded.prepare('SELECT COUNT(*) AS n FROM gate_checkins').get()?.n, previousVersion === 8 ? 1 : 0);
    assert.equal(upgraded.prepare('SELECT COUNT(*) AS n FROM gate_redemptions').get()?.n, 0);
    if (previousVersion === 8) {
      assert.throws(() => upgraded.prepare(`
        INSERT INTO gate_checkins SELECT ?, destination_genesis_hash, policy_id, asset_name_hex, event_id, tier_id,
          gate, scanner_user_id, gate_session_id, owner_payment_key_hash, ownership_block_height, ownership_block_hash,
          ownership_observed_at, created_at, state FROM gate_checkins
      `).run('78'.repeat(32)), /UNIQUE/);
    }
    assert.deepEqual(upgraded.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { upgraded.close(); }
});
