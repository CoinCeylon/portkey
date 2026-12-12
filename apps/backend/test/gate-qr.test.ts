import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { decodeGateQr, encodeGateQr, encodeGateQrSigningBytes, GATE_QR_SLOT_MS, signGateQr } from '../../../packages/sdk/gate-qr.ts';
import type { CardanoTicketIdentity, GateQrMessageV1, GateQrValidationResult, GateSessionInfo } from '../../../packages/shared-types/gate-session.ts';
import type { CardanoWalletChallenge } from '../../../packages/shared-types/wallet-signature.ts';
import vector from '../../../tests/gate-qr-v1.fixture.json' with { type: 'json' };
import { hashToken } from '../src/auth.ts';
import { createGateQrValidator } from '../src/gate-qr.ts';
import { createGateSessions } from '../src/gate-sessions.ts';
import { createStaff } from '../src/staff.ts';
import type { TicketOwnershipObservation, TicketOwnershipProvider } from '../src/ticket-ownership.ts';
import { origin, purchaseFixture, type Session } from './support/purchase-fixture.ts';
import { syntheticWallet } from './support/wallet-proof-fixture.ts';

const eventTime = Date.parse('2027-01-02T10:05:00Z');
const holder = syntheticWallet('B7.2a holder');
const otherHolder = syntheticWallet('B7.2a other holder');
const route = { destinationGenesisHash: 'a1'.repeat(32), policyId: 'b2'.repeat(28) };
const ticket = { ...route, assetNameHex: '00415aff00' };

function fixtureKey(label: string) {
  const seed = createHash('sha256').update(label, 'utf8').digest();
  return createPrivateKey({ format: 'der', type: 'pkcs8', key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]) });
}
const signingKey = fixtureKey(vector.testKeyLabel);
const wrongKey = fixtureKey('Portkey B7.2a public wrong signing key');
const privateKey = await crypto.subtle.importKey(
  'pkcs8', Uint8Array.from(signingKey.export({ format: 'der', type: 'pkcs8' })), 'Ed25519', false, ['sign'],
);

function signed(message: GateQrMessageV1, key = signingKey) {
  const signature = sign(null, encodeGateQrSigningBytes(message), key).toString('hex');
  return encodeGateQr({ ...message, signature });
}

function decode(qr: string) {
  const payload = decodeGateQr(qr);
  assert.ok(payload);
  return payload;
}

type Found = Extract<TicketOwnershipObservation, { state: 'found' }>;

async function fixture(t: TestContext, { student = false, enabled = true } = {}) {
  const state = { time: eventTime, calls: 0, height: 100, hash: 'ae'.repeat(32),
    override: undefined as TicketOwnershipProvider['readTicket'] | undefined };
  let ownership: Omit<Found, 'observation'>;
  const now = () => state.time;
  function read(ticketId: Readonly<CardanoTicketIdentity>): TicketOwnershipObservation {
    assert.deepEqual(ticketId, ticket);
    return { ...ownership, observation: { blockHeight: state.height, blockHash: state.hash, observedAtUnixMs: now() } };
  }
  const provider: TicketOwnershipProvider = {
    async readTicket(ticketId, signal) {
      state.calls++;
      return state.override ? state.override(ticketId, signal) : read(ticketId);
    },
  };
  const gateSessions = { route, ownershipProvider: provider };
  const app = await purchaseFixture({ now, purchases: () => ({}), gateSessions: enabled ? gateSessions : undefined });
  t.after(() => app.close());
  const owner = await app.signIn('qr-owner@example.test');
  const attendee = await app.signIn('qr-attendee@example.test');
  const scanner = await app.signIn('qr-staff@example.test');
  const event = await app.createEvent(owner, 'QR test event');
  const tier = event.tiers[student ? 0 : 1];
  ownership = { state: 'found', ticket, eventId: event.id, tierId: tier.id, ownerPaymentKeyHash: holder.paymentKeyHash, status: 'admissible' };

  const base = `/events/${event.id}`;
  const scanPath = `${base}/gate-qr/validate`;
  const tokenHash = (account: Session) => hashToken(account.cookie.split('=')[1]);
  const userId = (account: Session) => String(app.db.prepare('SELECT user_id FROM sessions WHERE token_hash = ?').get(tokenHash(account))?.user_id);
  function grant(account = scanner, gate: string | null = 'north', role = 'scanner', eventId = event.id) {
    app.db.prepare(`
      INSERT INTO event_staff (event_id, user_id, role, gate, assigned_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(event_id, user_id, role) DO UPDATE SET gate = excluded.gate
    `).run(eventId, userId(account), role, gate, now());
  }

  async function activate() {
    const issued = await app.request<CardanoWalletChallenge>('POST', `${base}/gate-sessions/challenge`, attendee, {
      policyId: ticket.policyId, assetNameHex: ticket.assetNameHex, addressHex: holder.addressHex,
      temporaryPublicKey: vector.temporaryPublicKeyHex,
    });
    assert.equal(issued.status, 200, JSON.stringify(issued.data));
    const activated = await app.request<GateSessionInfo>('POST', `${base}/gate-sessions`, attendee, holder.signChallenge(issued.data));
    assert.equal(activated.status, 201, JSON.stringify(activated.data));
    return activated.data;
  }
  async function render(session: GateSessionInfo) {
    const result = await signGateQr(session, privateKey, now);
    assert.ok(result);
    return result.qr;
  }
  function scan(qr: string, caller = scanner, gate: string | null = 'north') {
    return app.request<GateQrValidationResult & { error?: { code: string } }>('POST', scanPath, caller,
      gate === null ? { qr } : { qr, gate });
  }

  const session = enabled ? await activate() : undefined;
  return {
    app, state, now, read, gateSessions, owner, scanner, attendee, event, tier, base, scanPath, tokenHash, userId, grant,
    get ownership() { return ownership; },
    set ownership(value) { ownership = value; },
    get session() { assert.ok(session); return session; },
    activate, render, scan,
    async qr() { assert.ok(session); return render(session); },
    revokeScanner: () => app.request('DELETE', `${base}/staff/${userId(scanner)}/scanner`, owner),
  };
}

test('Python fixture matches the exact canonical bytes and verifies independently with Node Ed25519', () => {
  const payload = decode(vector.qr);
  const bytes = Buffer.from(encodeGateQrSigningBytes(payload));
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(vector.temporaryPublicKeyHex, 'hex')]);
  const publicKey = createPublicKey({ key: spki, type: 'spki', format: 'der' });
  assert.equal(encodeGateQr(payload), vector.qr);
  assert.equal(bytes.toString('hex'), vector.signingBytesHex);
  assert.equal(JSON.parse(bytes.toString()).length, 9);
  assert.ok(verify(null, bytes, publicKey, Buffer.from(payload.signature, 'hex')));
  assert.equal(signed(payload), vector.qr);
});

test('Web Crypto signing rotates at 30-second boundaries, clamps expiry and discards an in-flight expired QR', async () => {
  const data = decode(vector.qr);
  const base = data.timeSlot * GATE_QR_SLOT_MS;
  const session: GateSessionInfo = {
    gateSessionId: data.gateSessionId, ticket: data.ticket, eventId: data.eventId,
    tierId: '611d0d97-91ea-4e49-9825-b4e8994d4335', temporaryPublicKey: vector.temporaryPublicKeyHex,
    createdAtUnixMs: base, expiresAtUnixMs: base + GATE_QR_SLOT_MS + 500, state: 'active',
  };
  assert.equal(privateKey.extractable, false);
  const first = await signGateQr(session, privateKey, () => base);
  assert.equal(first?.qr, vector.qr);
  assert.deepEqual(await signGateQr(session, privateKey, () => base + 29_999), first);
  const second = await signGateQr(session, privateKey, () => base + 30_000);
  assert.ok(second);
  assert.equal(second.expiresAtUnixMs, base + 30_500);
  assert.equal(decode(second.qr).timeSlot, data.timeSlot + 1);
  assert.notEqual(second.qr, first?.qr);
  assert.equal(await signGateQr(session, privateKey, () => base + 30_500), null);
  assert.equal(await signGateQr({ ...session, state: 'revoked' }, privateKey, () => base), null);
  let checks = 0;
  assert.equal(await signGateQr(session, privateKey, () => base + (checks++ === 0 ? 29_999 : 30_000)), null);
});

for (const student of [false, true]) {
  test(`event owner and assigned scanner verify a ${student ? 'student' : 'general'} ticket with fresh ownership`, async (t) => {
    const f = await fixture(t, { student });
    f.grant();
    const qr = await f.qr();
    assert.equal(f.tier.studentOnly, student);
    assert.equal((await f.scan(qr, f.owner, null)).status, 200);
    const scan = await f.scan(qr);
    assert.equal(scan.status, 200);
    assert.deepEqual(scan.data, { state: 'verified_not_admitted' });
    assert.equal(f.state.calls, 4);
    assert.ok(!JSON.stringify(f.app.logs).includes(qr));
    assert.ok(!JSON.stringify(f.app.logs).includes(decode(qr).signature));
  });
}

test('malformed, oversized, noncanonical or unsupported QR fails before ownership checks', async (t) => {
  const f = await fixture(t);
  f.grant();
  const qr = await f.qr();
  const fields = JSON.parse(qr) as unknown[];
  const withField = (index: number, value: unknown) => JSON.stringify(fields.map((item, i) => i === index ? value : item));
  for (const invalid of [
    'not JSON', '{}', qr + ' ', qr.replace(',', ', '), qr.replace('portkey', '\\u0070ortkey'),
    qr.replace(',1,', ',1.0,'), qr.replace(',1,', ',1e0,'), qr.replace('portkey:gate-qr', 'portkey:relay'),
    JSON.stringify(fields.slice(0, 9)), JSON.stringify([...fields, { publicKey: vector.temporaryPublicKeyHex }]),
    withField(1, 2), withField(4, ['b2'.repeat(28)]), withField(5, 'a'), withField(7, -1), withField(7, Number.MAX_SAFE_INTEGER),
    withField(8, '1798884330000'), withField(9, 'a'.repeat(127)), withField(9, 'A'.repeat(128)), 'é'.repeat(300),
  ]) {
    assert.equal((await f.scan(invalid)).data.error?.code, 'GATE_QR_INVALID');
  }
  assert.equal((await f.scan('x'.repeat(513))).data.error?.code, 'INVALID_REQUEST');
  assert.equal((await f.scan('x'.repeat(40_000))).status, 413);
  assert.equal((await f.app.request('POST', f.scanPath, f.scanner, { qr, gate: 'north', publicKey: vector.temporaryPublicKeyHex }))
    .data.error?.code, 'INVALID_REQUEST');
  assert.equal(f.state.calls, 2);
  const maximumAsset = { ...decode(qr), ticket: { ...ticket, assetNameHex: 'ab'.repeat(32) } };
  assert.ok(decodeGateQr(signed(maximumAsset)));
  assert.ok(decodeGateQr(signed({ ...maximumAsset, ticket: { ...ticket, assetNameHex: '' } })));
});

test('modified signatures, a different key and re-signed cross-scope payloads fail locally', async (t) => {
  const f = await fixture(t);
  f.grant();
  const qr = await f.qr();
  const data = decode(qr);
  const last = data.signature.endsWith('00') ? 'ff' : '00';
  assert.equal((await f.scan(encodeGateQr({ ...data, signature: data.signature.slice(0, -2) + last }))).data.error?.code,
    'GATE_QR_SIGNATURE_INVALID');
  assert.equal((await f.scan(signed(data, wrongKey))).data.error?.code, 'GATE_QR_SIGNATURE_INVALID');
  for (const modified of [
    { ...data, ticket: { ...ticket, assetNameHex: '00415aff01' } },
    { ...data, ticket: { ...ticket, policyId: 'c2'.repeat(28) } },
    { ...data, ticket: { ...ticket, destinationGenesisHash: 'c3'.repeat(32) } },
    { ...data, eventId: 'f81d4fae-7dec-41cb-a765-00a0c91e6bf6' },
  ]) {
    assert.equal((await f.scan(signed(modified))).data.error?.code, 'GATE_QR_SCOPE_MISMATCH');
  }
  assert.equal((await f.scan(signed({ ...data, gateSessionId: '99'.repeat(32) }))).data.error?.code, 'GATE_SESSION_INACTIVE');
  f.app.db.prepare('UPDATE gate_sessions SET temporary_public_key = ? WHERE id = ?')
    .run('01' + '00'.repeat(31), f.session.gateSessionId);
  assert.equal((await f.scan(qr)).data.error?.code, 'GATE_QR_SIGNATURE_INVALID');
  assert.equal(f.state.calls, 2);
});

test('server time enforces exact slot boundaries, exclusive expiry and the session lifetime cap', async (t) => {
  const f = await fixture(t);
  f.grant();
  const qr = await f.qr();
  const data = decode(qr);
  const start = data.timeSlot * GATE_QR_SLOT_MS;
  const next = signed({ ...data, timeSlot: data.timeSlot + 1, expiresAtUnixMs: start + 60_000 });
  f.state.time = start + 29_999;
  assert.equal((await f.scan(next)).data.error?.code, 'GATE_QR_NOT_YET_VALID');
  assert.equal((await f.scan(signed({ ...data, expiresAtUnixMs: start + 30_001 }))).data.error?.code, 'GATE_QR_LIFETIME_INVALID');
  assert.equal((await f.scan(signed({ ...data, expiresAtUnixMs: start }))).data.error?.code, 'GATE_QR_LIFETIME_INVALID');
  assert.equal((await f.scan(qr)).status, 200);
  f.state.time++;
  assert.equal((await f.scan(qr)).status, 410);
  assert.equal((await f.scan(next)).status, 200);
  f.app.db.prepare('UPDATE gate_sessions SET expires_at = ? WHERE id = ?').run(start + 30_500, f.session.gateSessionId);
  assert.equal((await f.scan(next)).data.error?.code, 'GATE_QR_LIFETIME_INVALID');
  const clipped = signed({ ...data, timeSlot: data.timeSlot + 1, expiresAtUnixMs: start + 30_500 });
  assert.equal((await f.scan(clipped)).status, 200);
  f.state.time = start + 30_500;
  assert.equal((await f.scan(clipped)).data.error?.code, 'GATE_QR_EXPIRED');
});

test('revoked, replaced and expired gate sessions cannot verify signed QRs', async (t) => {
  const f = await fixture(t);
  f.grant();
  const first = f.session;
  const firstQr = await f.qr();
  const second = await f.activate();
  assert.notEqual(second.gateSessionId, first.gateSessionId);
  assert.equal((await f.scan(firstQr)).data.error?.code, 'GATE_SESSION_INACTIVE');
  const secondQr = await f.render(second);
  assert.equal((await f.app.request('DELETE', `${f.base}/gate-sessions/${second.gateSessionId}`, f.attendee)).status, 204);
  assert.equal((await f.scan(secondQr)).data.error?.code, 'GATE_SESSION_INACTIVE');
  const third = await f.activate();
  f.state.time = third.expiresAtUnixMs;
  const message = decode(secondQr);
  const afterExpiry = signed({ ...message, gateSessionId: third.gateSessionId,
    timeSlot: Math.floor(f.now() / 30_000), expiresAtUnixMs: f.now() + 30_000 });
  assert.equal((await f.scan(afterExpiry)).data.error?.code, 'GATE_SESSION_INACTIVE');
  assert.equal(f.state.calls, 6);
});

test('gate verification rejects expired or logged-out attendee logins and a closed event', async (t) => {
  const f = await fixture(t);
  f.grant();
  const qr = await f.qr();
  const hash = f.tokenHash(f.attendee);
  const expiry = Number(f.app.db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(hash)?.expires_at);
  f.app.db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(f.now(), hash);
  assert.equal((await f.scan(qr)).data.error?.code, 'GATE_SESSION_INACTIVE');
  f.app.db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(expiry, hash);
  const data = decode(qr);
  f.state.time = Date.parse('2027-01-02T09:59:59Z');
  const beforeEvent = signed({ ...data, timeSlot: Math.floor(f.now() / 30_000), expiresAtUnixMs: f.now() + 1 });
  assert.equal((await f.scan(beforeEvent)).data.error?.code, 'GATE_SESSION_INACTIVE');
  f.state.time = eventTime;
  assert.equal((await f.app.request('POST', '/auth/logout', f.attendee)).status, 204);
  assert.equal((await f.scan(qr)).data.error?.code, 'GATE_SESSION_INACTIVE');
  assert.equal(f.state.calls, 2);
});

test('scanner needs current event and gate access, login, CSRF and configured Origin', async (t) => {
  const f = await fixture(t);
  const qr = await f.qr();
  const otherEvent = await f.app.createEvent(f.owner, 'Another event');
  f.grant(f.scanner, 'north', 'scanner', otherEvent.id);
  f.grant(f.scanner, 'north', 'registration');
  assert.equal((await f.scan(qr)).data.error?.code, 'SCANNER_FORBIDDEN');
  assert.equal((await f.app.request('POST', `/events/${otherEvent.id}/gate-qr/validate`, f.scanner, { gate: 'north', qr }))
    .data.error?.code, 'GATE_QR_SCOPE_MISMATCH');
  f.grant();
  assert.equal((await f.scan(qr, f.scanner, 'south')).data.error?.code, 'SCANNER_FORBIDDEN');
  assert.equal((await f.scan(qr, f.scanner, null)).data.error?.code, 'SCANNER_GATE_REQUIRED');
  assert.equal((await f.scan(qr, f.scanner, '../north')).data.error?.code, 'INVALID_REQUEST');
  assert.equal((await f.app.request('POST', f.scanPath, undefined, { qr, gate: 'north' })).status, 401);
  assert.equal((await f.scan(qr, { ...f.scanner, csrf: '' })).data.error?.code, 'CSRF_INVALID');
  assert.equal((await f.app.request('POST', f.scanPath, f.scanner, { gate: 'north', qr }, 'https://other.example'))
    .data.error?.code, 'ORIGIN_FORBIDDEN');
  assert.equal(f.state.calls, 2);
  f.grant(f.scanner, null);
  assert.equal((await f.scan(qr, f.scanner, null)).status, 200);
  assert.equal((await f.revokeScanner()).status, 204);
  assert.equal((await f.scan(qr)).data.error?.code, 'SCANNER_FORBIDDEN');
});

test('scanner verification fails closed when a real ownership provider is unconfigured', async (t) => {
  const f = await fixture(t, { enabled: false });
  f.grant();
  const data = decode(vector.qr);
  const qr = signed({ ...data, eventId: f.event.id, timeSlot: Math.floor(f.now() / GATE_QR_SLOT_MS),
    expiresAtUnixMs: f.now() + GATE_QR_SLOT_MS });
  const result = await f.scan(qr);
  assert.equal(result.status, 503);
  assert.equal(result.data.error?.code, 'GATE_OWNERSHIP_UNAVAILABLE');
  assert.equal(f.state.calls, 0);
});

test('valid QR signatures still require current ownership, matching canonical point and eligible user token', async (t) => {
  const f = await fixture(t);
  f.grant();
  const qr = await f.qr();
  const original = f.ownership;

  f.state.override = async () => ({ state: 'unknown', ticket, observation: {
    blockHeight: 100, blockHash: f.state.hash, observedAtUnixMs: f.now(),
  } });
  assert.equal((await f.scan(qr)).data.error?.code, 'GATE_TICKET_NOT_FOUND');
  f.state.override = undefined;
  f.state.height = 99;
  assert.equal((await f.scan(qr)).data.error?.code, 'GATE_OWNERSHIP_STALE');
  f.state.height = 100;
  f.state.hash = 'ad'.repeat(32);
  assert.equal((await f.scan(qr)).data.error?.code, 'GATE_OWNERSHIP_STALE');
  f.state.height++;
  f.state.override = async () => ({ ...original, observation: {
    blockHeight: f.state.height, blockHash: f.state.hash, observedAtUnixMs: f.now() - 30_001,
  } });
  assert.equal((await f.scan(qr)).data.error?.code, 'GATE_OWNERSHIP_STALE');
  f.state.override = undefined;

  f.ownership = { ...original, ownerPaymentKeyHash: otherHolder.paymentKeyHash };
  assert.equal((await f.scan(qr)).data.error?.code, 'GATE_TICKET_OWNER_CHANGED');
  f.ownership = { ...original, tierId: f.event.tiers[0].id };
  assert.equal((await f.scan(qr)).data.error?.code, 'GATE_TICKET_SCOPE_MISMATCH');
  f.ownership = { ...original, eventId: 'ddc1ddb1-3376-4d9b-a996-56c369321323' };
  assert.equal((await f.scan(qr)).data.error?.code, 'GATE_TICKET_SCOPE_MISMATCH');
  for (const mismatch of [{ policyId: 'be'.repeat(28) }, { assetNameHex: '00415a' }, { destinationGenesisHash: 'ec'.repeat(32) }]) {
    f.ownership = { ...original, ticket: { ...ticket, ...mismatch } };
    assert.equal((await f.scan(qr)).data.error?.code, 'GATE_OWNERSHIP_INVALID');
  }
  for (const status of ['redeemed', 'cancelled', 'resale_locked', 'ineligible'] as const) {
    f.ownership = { ...original, status };
    assert.equal((await f.scan(qr)).data.error?.code, 'GATE_TICKET_INELIGIBLE');
  }
  f.ownership = original;
  assert.equal((await f.scan(qr)).status, 200);
});

test('provider outages and timeout with abort signal never produce successful validation', async (t) => {
  const f = await fixture(t);
  f.grant();
  const qr = await f.qr();
  f.state.override = async () => ({ state: 'unavailable' });
  assert.equal((await f.scan(qr)).data.error?.code, 'GATE_OWNERSHIP_UNAVAILABLE');
  let aborted = false;
  f.state.override = async (_ticket, signal) => new Promise(() => {
    signal.addEventListener('abort', () => { aborted = true; }, { once: true });
  });
  const result = await f.scan(qr);
  assert.equal(result.status, 503);
  assert.equal(result.data.error?.code, 'GATE_OWNERSHIP_UNAVAILABLE');
  assert.ok(aborted);
});

test('QR, session, attendee login and admission window are rechecked after ownership lookup', async (t) => {
  const f = await fixture(t);
  f.grant();
  const qr = await f.qr();
  const data = decode(qr);
  f.state.override = async (ticketId) => {
    f.state.time = data.expiresAtUnixMs;
    return f.read(ticketId);
  };
  assert.equal((await f.scan(qr)).data.error?.code, 'GATE_QR_EXPIRED');

  const clipped = f.state.time + 10_000;
  f.app.db.prepare('UPDATE gate_sessions SET expires_at = ? WHERE id = ?').run(clipped, f.session.gateSessionId);
  const endingQr = signed({ ...data, timeSlot: data.timeSlot + 1, expiresAtUnixMs: clipped });
  f.state.override = async (ticketId) => {
    f.state.time = clipped;
    return f.read(ticketId);
  };
  assert.equal((await f.scan(endingQr)).data.error?.code, 'GATE_SESSION_INACTIVE');

  f.state.override = undefined;
  const upcoming = await f.activate();
  const nextQr = await f.render(upcoming);
  f.state.override = async (ticketId) => {
    assert.equal((await f.app.request('PATCH', `/events/${f.event.id}`, f.owner, { endsAt: '2027-01-02T10:05:35Z' })).status, 200);
    return f.read(ticketId);
  };
  assert.equal((await f.scan(nextQr)).data.error?.code, 'GATE_SESSION_INACTIVE');

  assert.equal((await f.app.request('PATCH', `/events/${f.event.id}`, f.owner, { endsAt: '2027-01-02T12:00:00Z' })).status, 200);
  f.state.override = undefined;
  const replacement = await f.activate();
  const replacementQr = await f.render(replacement);
  f.state.override = async (ticketId) => {
    assert.equal((await f.app.request('POST', '/auth/logout', f.attendee)).status, 204);
    return f.read(ticketId);
  };
  assert.equal((await f.scan(replacementQr)).data.error?.code, 'GATE_SESSION_INACTIVE');
});

test('scanner revoke, gate reassignment and scanner logout during ownership lookup prevent verification', async (t) => {
  const f = await fixture(t);
  f.grant();
  const qr = await f.qr();
  f.state.override = async (ticketId) => {
    assert.equal((await f.revokeScanner()).status, 204);
    return f.read(ticketId);
  };
  assert.equal((await f.scan(qr)).data.error?.code, 'SCANNER_FORBIDDEN');
  f.grant();
  f.state.override = async (ticketId) => {
    f.grant(f.scanner, 'south');
    return f.read(ticketId);
  };
  assert.equal((await f.scan(qr)).data.error?.code, 'SCANNER_FORBIDDEN');
  f.grant();
  f.state.override = async (ticketId) => {
    assert.equal((await f.app.request('POST', '/auth/logout', f.scanner)).status, 204);
    return f.read(ticketId);
  };
  assert.equal((await f.scan(qr)).status, 401);
});

test('repeated validation is read-only outside rate buckets and never creates admission state', async (t) => {
  const f = await fixture(t);
  f.grant();
  const qr = await f.qr();
  function snapshot() {
    const schema = f.app.db.prepare('SELECT name, sql FROM sqlite_schema ORDER BY name').all();
    const tables = f.app.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name <> 'rate_limits' ORDER BY name").all();
    const rows = tables.map(({ name }) => f.app.db.prepare(`SELECT * FROM "${String(name).replaceAll('"', '""')}"`).all());
    return { schema, rows };
  }
  const before = snapshot();
  const ownership = structuredClone(f.ownership);
  for (let i = 0; i < 3; i++) {
    const result = await f.scan(qr);
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, { state: 'verified_not_admitted' });
  }
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(f.ownership, ownership);
  assert.equal(f.state.calls, 5);
});

test('persistent QR account and connected-IP quotas apply before ownership queries', async (t) => {
  const f = await fixture(t);
  f.grant();
  const qr = await f.qr();
  assert.equal((await f.scan(qr)).status, 200);
  for (let i = 1; i < 60; i++) assert.equal((await f.scan('bad')).data.error?.code, 'GATE_QR_INVALID');
  const limited = await f.scan(qr);
  assert.equal(limited.status, 429);
  assert.equal(limited.data.error?.code, 'GATE_QR_RATE_LIMITED');
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
  f.app.db.prepare("UPDATE rate_limits SET count = 300 WHERE bucket = 'gate-qr-validate-ip'").run();
  const spoofed = await f.app.request('POST', f.scanPath, f.owner, { qr }, origin, { 'X-Forwarded-For': '203.0.113.71' });
  assert.equal(spoofed.status, 429);
  assert.equal(f.state.calls, 3);
});

test('B7.2b local recheck keeps the verified identity private and fails when permissions or time change', async (t) => {
  const f = await fixture(t);
  f.grant();
  const sessions = createGateSessions(f.app.db, f.now, f.gateSessions);
  const staff = createStaff(f.app.db, { async sendOtp() {}, async sendInvitation() {} }, f.now);
  const validator = createGateQrValidator(sessions, staff, f.now);
  const qr = await f.qr();
  const result = await validator.validate(f.event.id, 'north', qr, () => f.userId(f.scanner));
  assert.deepEqual(result.ticket, ticket);
  assert.equal(result.tierId, f.tier.id);
  assert.deepEqual(result.observation, { observedAtUnixMs: eventTime, blockHeight: 100, blockHash: f.state.hash });
  result.ticket.assetNameHex = 'dd';
  result.observation.blockHash = 'ff'.repeat(32);
  assert.doesNotThrow(result.recheckLocal);
  assert.equal(f.state.calls, 3);
  f.state.time += GATE_QR_SLOT_MS;
  assert.throws(result.recheckLocal, { code: 'GATE_QR_EXPIRED' });
  f.state.time = eventTime;
  assert.equal((await f.revokeScanner()).status, 204);
  assert.throws(result.recheckLocal, { code: 'SCANNER_FORBIDDEN' });
});
