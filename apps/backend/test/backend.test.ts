import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { createApp } from '../src/app.ts';
import { hashToken } from '../src/auth.ts';
import { loadConfig } from '../src/config.ts';
import { openDatabase } from '../src/db.ts';
import type { LogEntry } from '../src/http.ts';
import type { Mailer } from '../src/mail.ts';

const origin = 'http://localhost:3000';
const windowStart = Date.UTC(2026, 11, 8);
const minute = 60_000;
const email = 'student@example.test';
const hostEmail = 'host@example.test';

type Account = { id: string; email: string; portals: { consumer: boolean; organiser: boolean; scanner: boolean } };
type Session = { account: Account; csrfToken: string; cookie: string };
type EventRecord = { settingsFrozen: boolean; poster: string; doorsNote: string; id: string; visibility: string; chainStatus: string; studentClaimLimit: number; startsAt: string;
  title: string; tiers: { id: string; name: string; priceLovelace: number }[] };

const eventInput = {
  title: 'Synthetic campus concert',
  description: 'A ticketed rehearsal for integration testing.',
  venue: 'Test auditorium',
  city: 'Gampaha',
  category: 'Campus',
  startsAt: '2026-12-19T19:00:00+05:30',
  endsAt: '2026-12-19T22:30:00+05:30',
  timeZone: 'Asia/Colombo',
  resaleCapBps: 10_500,
  royaltyBps: 500,
  tiers: [{ name: 'Student', priceLovelace: 7_500_000, supply: 150, studentOnly: true }],
};

async function fixture(t: TestContext, options: { secure?: boolean; file?: string } = {}) {
  const db = openDatabase(options.file ?? ':memory:');
  const otps = new Map<string, string>();
  const invitations = new Map<string, string>();
  const logs: LogEntry[] = [];
  let time = windowStart;
  let failMail = false;
  const mailer: Mailer = {
    async sendOtp(address, code) {
      otps.set(address, code);
      if (failMail) throw new Error('Test SMTP rejection');
    },
    async sendInvitation(address, _event, token) {
      invitations.set(address, token);
      if (failMail) throw new Error('Test SMTP rejection');
    },
  };
  const server = createApp({
    db, mailer, frontendOrigin: origin, authKey: randomBytes(32), now: () => time, log: (entry) => logs.push(entry),
    secureCookies: options.secure ?? false,
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/api/v1`;

  async function request<T = Record<string, unknown>>(path: string, {
    method = 'GET', body, session, headers: custom,
  }: { method?: string; body?: object; session?: Session; headers?: Record<string, string> } = {}) {
    const headers = new Headers({ Origin: origin });
    if (body) headers.set('Content-Type', 'application/json');
    if (session) {
      headers.set('Cookie', session.cookie);
      headers.set('X-CSRF-Token', session.csrfToken);
    }
    for (const [name, value] of Object.entries(custom ?? {})) headers.set(name, value);
    const response = await fetch(url + path, { method, headers, body: body && JSON.stringify(body) });
    const data = response.status !== 204 ? await response.json() as T : undefined as T;
    return { status: response.status, headers: response.headers, data };
  }
  const issue = (email: string, portal = 'consumer') => request('/auth/otp/request', { method: 'POST', body: { email, portal } });
  const verify = (email: string, code: string, portal = 'consumer') =>
    request<{ account: Account; csrfToken: string }>('/auth/otp/verify', { method: 'POST', body: { email, code, portal } });
  async function login(address: string, portal = 'consumer'): Promise<Session> {
    assert.equal((await issue(address, portal)).status, 202);
    const otp = otps.get(address.trim().toLowerCase());
    assert.ok(otp);
    const response = await verify(address, otp, portal);
    assert.equal(response.status, 200);
    const cookie = response.headers.get('Set-Cookie')?.split(';', 1)[0];
    assert.ok(cookie);
    assert.ok(response.headers.get('Set-Cookie')?.includes(options.secure ? 'Path=/' : 'Path=/api/v1'));
    return { ...response.data, cookie };
  }
  async function onboard(session: Session) {
    assert.equal((await request('/organiser/profile', { method: 'PUT', session, body: { displayName: 'Test venue team' } })).status, 200);
  }
  async function createEvent(session: Session, title = eventInput.title) {
    const event = await request<EventRecord>('/events', { method: 'POST', session, body: { ...eventInput, title } });
    assert.equal(event.status, 201);
    return event.data;
  }
  async function invite(eventId: string, session: Session, recipient: string, role = 'scanner', gate?: string) {
    const result = await request<{ id: string; status: string }>(`/events/${eventId}/invitations`, {
      method: 'POST', session, body: { email: recipient, role, gate },
    });
    assert.equal(result.status, 201);
    const token = invitations.get(recipient);
    assert.ok(token);
    assert.ok(!JSON.stringify(result.data).includes(token));
    return { token, id: result.data.id };
  }
  const accept = (session: Session, token: string) =>
    request<{ userId: string; gate: string | null }>('/invitations/accept', { method: 'POST', session, body: { token } });
  return { db, request, otps, invitations, issue, verify, login, onboard, createEvent, invite, accept, logs,
    advance: (ms: number) => { time += ms; },
    breakMail: () => { failMail = true; },
  };
}

const wrongCode = (code: string) => (code[0] === '0' ? '1' : '0') + code.slice(1);

test('registration and repeated login normalize email into one shared account', async (t) => {
  const api = await fixture(t);
  const first = await api.login(' STUDENT@EXAMPLE.TEST ', 'consumer');
  assert.equal(first.account.email, email);
  const stored = api.db.prepare('SELECT email_key, digest FROM otp_challenges').get();
  assert.ok(typeof stored?.digest === 'string' && /^[a-f0-9]{64}$/.test(stored.digest));
  assert.ok(typeof stored?.email_key === 'string' && !stored.email_key.includes(email));
  api.advance(minute);
  const second = await api.login(email, 'organiser');
  assert.equal(second.account.id, first.account.id);
  assert.deepEqual(second.account.portals, { consumer: true, organiser: false, scanner: false });
  assert.equal(api.db.prepare('SELECT count(*) AS count FROM users').get()?.count, 1);
});

test('incorrect, expired, unknown-account, and reused codes return the same error', async (t) => {
  const api = await fixture(t);
  await api.issue(email);
  const first = api.otps.get(email)!;
  const wrong = await api.verify(email, wrongCode(first));
  const unknown = await api.verify('unknown@example.test', first);
  api.advance(5 * minute);
  const expired = await api.verify(email, first);
  for (const result of [wrong, expired, unknown]) {
    assert.equal(result.status, 401);
    const data = result.data as unknown as { error: { code: string; message: string; requestId: string } };
    assert.equal(data.error.code, 'OTP_INVALID');
    assert.equal(data.error.message, 'Invalid or expired code');
  }
  const session = await api.login(email);
  const reused = await api.verify(email, api.otps.get(email)!);
  assert.equal(reused.status, 401);
  assert.ok(session.account.id);
});

test('OTP attempts are bounded, resends cool down, and requests are rate limited', async (t) => {
  const api = await fixture(t);
  assert.equal((await api.issue(email)).status, 202);
  const cooldown = await api.issue(email);
  assert.equal(cooldown.status, 429);
  assert.equal(cooldown.headers.get('Retry-After'), '60');
  const code = api.otps.get(email)!;
  const invalid = await Promise.all(Array.from({ length: 5 }, () => api.verify(email, wrongCode(code))));
  assert.ok(invalid.every(({ status }) => status === 401));
  assert.equal((await api.verify(email, code)).status, 401);
  assert.equal(api.db.prepare('SELECT attempts_left FROM otp_challenges').get()?.attempts_left, 0);
  for (let count = 0; count < 3; count++) {
    api.advance(minute);
    assert.equal((await api.issue(email)).status, 202);
  }
  api.advance(minute);
  assert.equal((await api.issue(email)).status, 429);

  const requests = await Promise.all(Array.from({ length: 16 }, (_, i) => api.issue(`quota-${i}@example.test`)));
  assert.equal(requests.filter(({ status }) => status === 202).length, 14);
  assert.equal(requests.filter(({ status }) => status === 429).length, 2);
});

test('a racing OTP verification creates exactly one session', async (t) => {
  const api = await fixture(t);
  await api.issue(email);
  const code = api.otps.get(email)!;
  const pair = await Promise.all([api.verify(email, code), api.verify(email, code)]);
  assert.deepEqual(pair.map(({ status }) => status).sort(), [200, 401]);
  assert.equal(api.db.prepare('SELECT count(*) AS count FROM sessions').get()?.count, 1);
});

test('HTTP-only session authentication, CSRF, and logout revoke the stored session', async (t) => {
  const api = await fixture(t, { secure: true });
  await api.issue(email);
  const signed = await api.verify(email, api.otps.get(email)!);
  const header = signed.headers.get('Set-Cookie') ?? '';
  assert.ok(header.startsWith('__Host-portkey_session='));
  for (const attribute of ['HttpOnly', 'SameSite=Strict', 'Secure', 'Path=/']) assert.ok(header.includes(attribute));
  const session = { ...signed.data, cookie: header.split(';', 1)[0] };
  const token = session.cookie.split('=')[1];
  assert.ok(api.db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(hashToken(token)));
  assert.ok(!api.db.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get(token));
  assert.equal((await api.request('/auth/me', { session })).status, 200);
  assert.equal((await api.request('/users', { session })).status, 200);
  assert.equal((await api.request('/auth/logout', { method: 'POST', session, headers: { 'X-CSRF-Token': 'wrong' } })).status, 403);
  assert.equal((await api.request('/auth/logout', { method: 'POST', session })).status, 204);
  assert.equal((await api.request('/auth/me', { session })).status, 401);
});

test('sessions expire and login-portal selection grants no organiser or scanner authority', async (t) => {
  const api = await fixture(t);
  assert.equal((await api.request('/scanner/events')).status, 401);
  const scanner = await api.login(email, 'scanner');
  assert.equal((await api.request('/scanner/events', { session: scanner })).status, 403);
  assert.equal((await api.request('/events', { method: 'POST', body: eventInput, session: scanner })).status, 403);
  api.advance(24 * 60 * minute);
  assert.equal((await api.request('/auth/me', { session: scanner })).status, 401);
});

test('organisers own drafts, can list them locally and can edit and delete drafts', async (t) => {
  const api = await fixture(t);
  const session = await api.login(hostEmail);
  await api.onboard(session);
  const draft = await api.createEvent(session);
  assert.match(draft.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(draft.visibility, 'draft');
  assert.equal(draft.chainStatus, 'unregistered');
  assert.equal(draft.settingsFrozen, false);
  assert.equal(draft.poster, '/posters/kelaniya.jpg');
  assert.equal(draft.studentClaimLimit, 1);
  assert.equal(draft.startsAt, '2026-12-19T13:30:00.000Z');
  assert.equal(draft.tiers[0].priceLovelace, 7_500_000);
  assert.equal((await api.request(`/events/${draft.id}`)).status, 404);
  assert.equal((await api.request<{ events: EventRecord[] }>('/events?scope=owned', { session })).data.events.length, 1);
  const edited = await api.request<EventRecord>(`/events/${draft.id}`, {
    method: 'PATCH', session, body: { visibility: 'listed', title: 'Updated',
      poster: '/posters/mora.jpg', doorsNote: 'Doors open at 6pm',
      tiers: [{ ...eventInput.tiers[0], id: draft.tiers[0].id, supply: 10 },
        { ...eventInput.tiers[0], name: 'Guest', studentOnly: false }] },
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.tiers[0].id, draft.tiers[0].id);
  assert.equal(edited.data.chainStatus, 'unregistered');
  assert.notEqual(edited.data.tiers[1].id, draft.tiers[0].id);
  const saved = (await api.request<EventRecord>(`/events/${draft.id}`)).data;
  assert.equal(saved.id, draft.id);
  assert.equal(saved.poster, '/posters/mora.jpg');
  assert.equal(saved.doorsNote, 'Doors open at 6pm');
  assert.deepEqual(saved.tiers, edited.data.tiers);
  assert.equal((await api.request<{ events: EventRecord[] }>('/events')).data.events[0].title, 'Updated');
  assert.equal((await api.request(`/events/${draft.id}`, { method: 'DELETE', session })).status, 409);
  assert.equal((await api.request(`/events/${draft.id}`, { method: 'PATCH', session, body: { visibility: 'draft' } })).status, 200);
  assert.equal((await api.request(`/events/${draft.id}`, { method: 'DELETE', session })).status, 204);
});

test('another organiser cannot change a draft or manage its staff', async (t) => {
  const api = await fixture(t);
  const owner = await api.login(hostEmail);
  const stranger = await api.login('other-host@example.test', 'organiser');
  await api.onboard(owner);
  await api.onboard(stranger);
  const event = await api.createEvent(owner);
  assert.equal((await api.request(`/events/${event.id}`, { method: 'PATCH', session: stranger, body: { title: 'Unwanted' } })).status, 404);
  for (const subresource of ['staff', 'invitations']) {
    assert.equal((await api.request(`/events/${event.id}/${subresource}`, { session: stranger })).status, 404);
  }
  assert.equal((await api.request(`/events/${event.id}`, { method: 'DELETE', session: stranger })).status, 404);
});

test('one identity uses consumer, organiser and assigned scanner portals', async (t) => {
  const api = await fixture(t);
  const operator = await api.login(email, 'consumer');
  const owner = await api.login(hostEmail, 'organiser');
  await api.onboard(operator);
  await api.onboard(owner);
  const assignment = await api.createEvent(owner);
  const invite = await api.invite(assignment.id, owner, email, 'scanner', 'north-gate');
  assert.equal((await api.accept(operator, invite.token)).status, 200);
  const profile = await api.request<{ account: Account }>('/auth/me', { session: operator });
  assert.equal(profile.data.account.id, operator.account.id);
  assert.deepEqual(profile.data.account.portals, { consumer: true, organiser: true, scanner: true });
  const staff = await api.request<{ staff: { userId: string; role: string; gate: string }[] }>(`/events/${assignment.id}/staff`, { session: owner });
  assert.equal(staff.data.staff[0].role, 'scanner');
  assert.equal(staff.data.staff[0].gate, 'north-gate');
  assert.equal(staff.data.staff[0].userId, operator.account.id);
});

test('wrong-account, expired, previously accepted and revoked invitations are rejected', async (t) => {
  const api = await fixture(t);
  let owner = await api.login(hostEmail);
  let scanner = await api.login(email);
  const wrong = await api.login('wrong@example.test');
  await api.onboard(owner);
  const event = await api.createEvent(owner);
  const active = await api.invite(event.id, owner, email, 'registration');
  assert.ok(api.db.prepare('SELECT 1 FROM invitations WHERE token_hash = ?').get(hashToken(active.token)));
  assert.ok(!api.db.prepare('SELECT 1 FROM invitations WHERE token_hash = ?').get(active.token));
  assert.equal((await api.accept(wrong, active.token)).status, 400);
  const concurrent = await Promise.all([api.accept(scanner, active.token), api.accept(scanner, active.token)]);
  assert.deepEqual(concurrent.map(({ status }) => status).sort(), [200, 400]);
  assert.equal((await api.request('/scanner/events', { session: scanner })).status, 403);

  const revoked = await api.invite(event.id, owner, email);
  assert.equal((await api.request(`/events/${event.id}/invitations/${revoked.id}`, { method: 'DELETE', session: owner })).status, 204);
  assert.equal((await api.accept(scanner, revoked.token)).status, 400);

  const expired = await api.invite(event.id, owner, email);
  api.advance(24 * 60 * minute);
  owner = await api.login(hostEmail);
  scanner = await api.login(email);
  assert.equal((await api.accept(scanner, expired.token)).status, 400);
  const saved = await api.request<{ invitations: { status: string }[] }>(`/events/${event.id}/invitations`, { session: owner });
  assert.ok(saved.data.invitations.some(({ status }) => status === 'expired'));
});

test('scanner access is event and gate scoped and revocation takes effect for existing sessions', async (t) => {
  const api = await fixture(t);
  const owner = await api.login(hostEmail);
  const scanner = await api.login(email, 'scanner');
  await api.onboard(owner);
  const publicEvent = await api.createEvent(owner);
  const assignedEvent = await api.createEvent(owner, 'Assigned event');
  const active = await api.invite(assignedEvent.id, owner, email, 'scanner', 'door-a');
  assert.equal((await api.accept(scanner, active.token)).status, 200);

  const list = await api.request<{ accountId: string; redemptionEnabled: boolean; events: { id: string }[] }>(
    '/scanner/events', { session: scanner });
  assert.equal(list.data.accountId, scanner.account.id);
  assert.equal(list.data.redemptionEnabled, false);
  assert.deepEqual(list.data.events.map(({ id }) => id), [assignedEvent.id]);
  assert.equal((await api.request(`/scanner/events/${publicEvent.id}`, { session: scanner })).status, 403);
  const match = await api.request(`/scanner/events/${assignedEvent.id}?gate=door-a`, { session: scanner });
  assert.equal(match.status, 200);
  for (const key of ['ownerId', 'tiers', 'resaleCapBps', 'royaltyBps', 'email']) {
    assert.ok(!(key in match.data));
  }
  assert.equal((await api.request(`/scanner/events/${assignedEvent.id}?gate=door-b`, { session: scanner })).status, 403);
  assert.equal((await api.request(`/events/${assignedEvent.id}`, { session: scanner, method: 'PATCH', body: { title: 'Forged' } })).status, 404);
  assert.equal((await api.request(`/events/${assignedEvent.id}/invitations`, { method: 'POST', session: scanner,
    body: { email, role: 'scanner' } })).status, 404);

  const pending = await api.invite(assignedEvent.id, owner, email);
  assert.equal((await api.request(`/events/${assignedEvent.id}/staff/${scanner.account.id}/scanner`, {
    method: 'DELETE', session: owner,
  })).status, 204);
  assert.equal((await api.request(`/scanner/events/${assignedEvent.id}`, { session: scanner })).status, 403);
  assert.equal((await api.request('/scanner/events', { session: scanner })).status, 403);
  assert.equal((await api.accept(scanner, pending.token)).status, 400);
  assert.equal((await api.request('/auth/me', { session: scanner })).status, 200);
});

test('owners can access scanning for their events and any gate', async (t) => {
  const api = await fixture(t);
  const owner = await api.login(hostEmail);
  await api.onboard(owner);
  const event = await api.createEvent(owner);
  const result = await api.request<{ authorisedAs: string; gate: string | null }>(`/scanner/events/${event.id}?gate=any-gate`, { session: owner });
  assert.equal(result.status, 200);
  assert.equal(result.data.authorisedAs, 'owner');
  assert.equal(result.data.gate, null);
});

test('invalid dates, prices, supplies, policy flags and tier configurations are rejected', async (t) => {
  const api = await fixture(t);
  const owner = await api.login(hostEmail);
  await api.onboard(owner);
  const tier = eventInput.tiers[0];
  const invalid = [
    { startsAt: '2026-02-30T10:00:00Z' },
    { startsAt: '2026-12-19T10:00:00+29:00' },
    { startsAt: eventInput.endsAt },
    { timeZone: 'Not/Real' },
    { tiers: [{ ...tier, priceLovelace: 1.5 }] },
    { tiers: [{ ...tier, priceLovelace: -1 }] },
    { tiers: [{ ...tier, priceLovelace: Number.MAX_SAFE_INTEGER + 1 }] },
    { tiers: [{ ...tier, supply: 0 }] },
    { tiers: [] },
    { tiers: [tier, { ...tier, name: 'student' }] },
    { royaltyBps: 2001 },
    { resaleCapBps: 9999 },
    { studentClaimLimit: 2 },
    { chainStatus: 'confirmed' },
    { ownerId: owner.account.id },
    { poster: 'https://example.test/image' },
    { doorsNote: 'x'.repeat(301) },
    { settingsFrozen: false },
  ];
  for (const fields of invalid) {
    assert.equal((await api.request('/events', { method: 'POST', session: owner, body: { ...eventInput, ...fields } })).status, 400);
  }
  const own = await api.createEvent(owner);
  const another = await api.createEvent(owner);
  assert.equal((await api.request(`/events/${own.id}`, { method: 'PATCH', session: owner,
    body: { tiers: [{ ...tier, id: another.tiers[0].id }] } })).status, 400);
  assert.equal((await api.request<EventRecord>(`/events/${own.id}`, { session: owner })).data.tiers[0].id, own.tiers[0].id);
});

test('health and readiness, origin policy, and logging exclude private request fields', async (t) => {
  const api = await fixture(t);
  const health = await api.request('/health');
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('x-portkey-time'), String(windowStart));
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.equal((await api.request('/ready')).status, 200);
  const denied = await api.request('/auth/otp/request', { method: 'POST', body: { email },
    headers: { Origin: 'https://untrusted.example.test' } });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
  const preflight = await api.request('/events', { method: 'OPTIONS', headers: {
    'Access-Control-Request-Method': 'POST',
    'Access-Control-Request-Headers': 'Content-Type, X-CSRF-Token',
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(preflight.headers.get('Access-Control-Allow-Credentials'), 'true');
  assert.equal((await api.request('/events', { method: 'OPTIONS', headers: {
    'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'Authorization',
  } })).status, 403);
  const session = await api.login(email);
  await api.onboard(session);
  const event = await api.createEvent(session);
  const invite = await api.invite(event.id, session, 'staff@example.test');
  const logged = JSON.stringify(api.logs);
  for (const value of [email, session.cookie, session.csrfToken, invite.token, 'staff@example.test', JSON.stringify(api.otps.get(email)!)]) {
    assert.ok(!logged.includes(value), 'Sensitive data in request logs');
  }
  assert.ok(api.logs.every((entry) => Object.keys(entry).sort().join(',') === 'durationMs,method,requestId,status'));
});

test('failed email delivery never enables its OTP or invitation', async (t) => {
  const api = await fixture(t);
  const owner = await api.login(hostEmail);
  const recipient = await api.login(email);
  await api.onboard(owner);
  const event = await api.createEvent(owner);
  api.breakMail();
  assert.equal((await api.issue('unsent@example.test')).status, 503);
  assert.equal((await api.verify('unsent@example.test', api.otps.get('unsent@example.test')!)).status, 401);
  assert.equal((await api.request(`/events/${event.id}/invitations`, { method: 'POST', session: owner,
    body: { email, role: 'scanner' } })).status, 503);
  assert.equal((await api.accept(recipient, api.invitations.get(email)!)).status, 400);
});

test('SQLite applies migrations once, persists accounts and events, and enforces foreign keys', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'portkey-db-test-'));
  const file = join(directory, 'portkey.sqlite');
  try {
    const now = Date.now();
    const db = openDatabase(file);
    try {
      assert.throws(() => db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run('hash', 'absent', now), /FOREIGN KEY/);
    } finally {
      db.close();
    }
    const child = await fixture(t, { file });
    const owner = await child.login(hostEmail);
    await child.onboard(owner);
    const event = await child.createEvent(owner);

    const reopened = openDatabase(file);
    try {
      assert.deepEqual(reopened.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => row.version), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
      assert.equal(reopened.prepare('SELECT email FROM users WHERE id = ?').get(owner.account.id)?.email, hostEmail);
      assert.equal(reopened.prepare('SELECT owner_id FROM events WHERE id = ?').get(event.id)?.owner_id, owner.account.id);
      assert.ok(reopened.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'event_staff_user_role'").get());
    } finally {
      reopened.close();
    }
  } finally {
    t.after(() => rmSync(directory, { recursive: true, force: true }));
  }
});

test('configuration requires real SMTP settings and an HTTPS production frontend origin', () => {
  assert.throws(() => loadConfig({ FRONTEND_ORIGIN: origin }), /SMTP_HOST/);
  const config = {
    FRONTEND_ORIGIN: origin,
    AUTH_KEY_HEX: randomBytes(32).toString('hex'),
    SMTP_HOST: 'smtp.example.test',
    SMTP_USER: 'test',
    SMTP_PASSWORD: 'synthetic-password',
    SMTP_FROM: 'sender@example.test',
  };
  assert.equal(loadConfig(config).secureCookies, false);
  assert.throws(() => loadConfig({ ...config, FRONTEND_ORIGIN: 'invalid' }), /FRONTEND_ORIGIN/);
  assert.throws(() => loadConfig({ ...config, NODE_ENV: 'production' }), /FRONTEND_ORIGIN/);
  assert.equal(loadConfig({ ...config, NODE_ENV: 'production', FRONTEND_ORIGIN: 'https://frontend.example.test' }).secureCookies, true);
});

test('an existing version-one database upgrades without losing identities', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'portkey-upgrade-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'portkey.sqlite');
  const userId = randomUUID();
  const prior = new DatabaseSync(file);
  try {
    const initial = readFileSync(new URL('../migrations/001_initial.sql', import.meta.url), 'utf8');
    prior.exec(initial);
    prior.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT');
    prior.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(1, '001_initial.sql');
    prior.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)').run(userId, email, windowStart);
  } finally {
    prior.close();
  }

  const upgraded = openDatabase(file);
  try {
    assert.equal(upgraded.prepare('SELECT email FROM users WHERE id = ?').get(userId)?.email, email);
    assert.equal(upgraded.prepare('SELECT name FROM schema_migrations WHERE version = 2').get()?.name, '002_indexes.sql');
  } finally {
    upgraded.close();
  }
});
