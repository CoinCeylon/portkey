import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import type { DatabaseSync } from 'node:sqlite';
import type { createRegistrationWorker } from '../../src/registration-worker.ts';
import { createApp, type AppOptions } from '../../src/app.ts';
import { openDatabase } from '../../src/db.ts';
import type { createGateRedemption } from '../../src/gate-redemption.ts';
import type { LogEntry } from '../../src/http.ts';
import type { PurchaseApiOptions } from '../../src/purchases.ts';
import type { StudentEligibilityOptions } from '../../src/student-eligibility.ts';

export const origin = 'http://localhost:3000';
export type Session = { cookie: string; csrf: string };

export async function purchaseFixture(options: {
  path?: string;
  authKey?: Buffer;
  now?: () => number;
  purchases: (db: DatabaseSync) => PurchaseApiOptions | Promise<PurchaseApiOptions>;
  gateSessions?: AppOptions['gateSessions'] | ((db: DatabaseSync) => AppOptions['gateSessions']);
  gateRedemption?: AppOptions['gateRedemption'];
  studentEligibility?: StudentEligibilityOptions;
  cardano?: AppOptions['cardano'];
}) {
  const db = openDatabase(options.path ?? ':memory:');
  const sent = new Map<string, string>();
  const logs: LogEntry[] = [];
  const purchases = await options.purchases(db);
  const gateSessions = typeof options.gateSessions === 'function' ? options.gateSessions(db) : options.gateSessions;
  const app = createApp({
    db, purchases, cardano: options.cardano, gateSessions, gateRedemption: options.gateRedemption,
    studentEligibility: options.studentEligibility, frontendOrigin: origin,
    secureCookies: false,
    authKey: options.authKey ?? randomBytes(32), now: options.now,
    mailer: {
      async sendOtp(email, code) { sent.set(email, code); },
      async sendInvitation() { throw new Error('Unexpected invitation'); },
    },
    log: (entry) => logs.push(entry),
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/api/v1`;

  async function request<T = { error?: { code: string }; state?: string; code?: string }>(
    method: string, path: string, session?: Session, body?: object, requestOrigin = origin, extraHeaders?: HeadersInit,
  ) {
    const headers = new Headers(extraHeaders);
    headers.set('Origin', requestOrigin);
    if (body) headers.set('Content-Type', 'application/json');
    if (session) {
      headers.set('Cookie', session.cookie);
      headers.set('X-CSRF-Token', session.csrf);
    }
    const res = await fetch(base + path,
      { method, headers, body: body && JSON.stringify(body) });
    return { status: res.status, headers: res.headers, data: (res.status === 204 ? undefined : await res.json()) as T };
  }

  async function signIn(email: string): Promise<Session> {
    assert.equal((await request('POST', '/auth/otp/request', undefined, { email })).status, 202);
    const result = await request<{ csrfToken: string }>('POST', '/auth/otp/verify', undefined, { email, code: sent.get(email) });
    assert.equal(result.status, 200);
    const cookie = result.headers.get('set-cookie')?.split(';', 1)[0];
    assert.ok(cookie && result.data.csrfToken);
    return { cookie, csrf: result.data.csrfToken };
  }

  async function createEvent(owner: Session, title = 'Synthetic B5.3 fixture') {
    assert.equal((await request('PUT', '/organiser/profile', owner, { displayName: 'Synthetic organiser' })).status, 200);
    const result = await request<{ id: string; tiers: { id: string; studentOnly: boolean }[] }>('POST', '/events', owner, {
      title, description: 'Local test', venue: 'Demo', city: 'Colombo', category: 'Campus', timeZone: 'UTC',
      startsAt: '2027-01-02T10:00:00Z', endsAt: '2027-01-02T12:00:00Z', resaleCapBps: 12_000, royaltyBps: 200,
      tiers: [
        { name: 'Student', priceLovelace: 5_000_000, supply: 100, studentOnly: true },
        { name: 'General', priceLovelace: 10_000_000, supply: 100, studentOnly: false },
      ],
    });
    assert.equal(result.status, 201);
    return result.data;
  }

  return { jobs: app.locals.eventRegistration as ReturnType<typeof createRegistrationWorker>, db, request, signIn, createEvent, logs, gateRedemption: app.locals.gateRedemption as ReturnType<typeof createGateRedemption>, async close() {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
  } };
}
