import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../../src/app.ts';
import { openDatabase } from '../../src/db.ts';
import type { LogEntry } from '../../src/http.ts';
import type { Mailer, OtpPurpose } from '../../src/mail.ts';

const origin = 'http://localhost:3000';
export const institutionalEmail = 'candidate@students.example.test';
type Session = { cookie: string; csrf: string };
export type Status = {
  id?: string;
  state: string;
  txId?: string | null;
  failure?: string | null;
  confirmedBlockHash?: string | null;
  confirmedBlockHeight?: number | null;
  status?: string;
  error?: { code: string };
};

export async function studentFixture(options: {
  path?: string;
  deployment: string;
  authKey?: Buffer;
  emailKey?: Buffer;
  now?: () => number;
  observeRequest?: (path: string, body?: object) => void;
}) {
  const db = openDatabase(options.path ?? ':memory:');
  const sent = new Map<string, string>();
  const logs: LogEntry[] = [];
  let failMail = false;
  const mailer: Mailer = {
    async sendOtp(email, code, purpose = 'login') {
      sent.set(`${purpose}:${email}`, code);
      if (failMail) throw new Error('Synthetic delivery failure');
    },
    async sendInvitation() { throw new Error('Unexpected email'); },
  };
  const front = {
    db, mailer, frontendOrigin: origin, secureCookies: false,
    authKey: options.authKey ?? randomBytes(32), now: options.now,
    studentEligibility: {
      domains: ['students.example.test'], emailKey: options.emailKey ?? randomBytes(32), deployment: options.deployment,
    },
    log: (entry: LogEntry) => logs.push(entry),
  };
  const server = createApp(front).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/api/v1`;

  async function request(path: string, body?: object, session?: Session) {
    const headers = new Headers({ Origin: origin });
    if (body) headers.set('Content-Type', 'application/json');
    if (session) {
      headers.set('Cookie', session.cookie);
      headers.set('X-CSRF-Token', session.csrf);
    }
    options.observeRequest?.(path, body);
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, data: await response.json() as Status, headers: response.headers };
  }

  function code(email: string, purpose: OtpPurpose) {
    const otp = sent.get(`${purpose}:${email.trim().toLowerCase()}`);
    assert.ok(otp);
    return otp;
  }

  async function signIn(email: string) {
    assert.equal((await request('/auth/otp/request', { email })).status, 202);
    const response = await request('/auth/otp/verify', { email, code: code(email, 'login') });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('Set-Cookie')?.split(';', 1)[0];
    const csrf = (response.data as unknown as { csrfToken: string }).csrfToken;
    assert.ok(cookie && csrf);
    return { cookie, csrf };
  }

  return {
    db, code, logs, request, signIn, breakMail: () => { failMail = true; },
    issue: (session: Session, email: string, commitment: string) =>
      request('/students/verification/request', { email, commitment }, session),
    verify: (session: Session, email: string, commitment: string, otp = code(email, 'student_eligibility')) =>
      request('/students/verification/verify', { email, commitment, code: otp }, session),
    status: (session: Session) => request('/students/credential', undefined, session),
    retry: (session: Session) => request('/students/credential/retry', {}, session),
    async close() {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      db.close();
    },
  };
}
