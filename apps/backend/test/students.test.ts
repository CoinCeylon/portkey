import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { openDatabase } from '../src/db.ts';
import { createStudentIssuance, type StudentIssuer } from '../src/student-issuance.ts';
import { institutionalEmail, studentFixture } from './support/student-fixture.ts';

const deployment = 'undeployed1:synthetic-test-deployment';
const minute = 60_000;
const leaf = 'ab'.repeat(32);
const otherLeaf = 'cd'.repeat(32);
const block = { hash: '1'.repeat(64), height: 42 };
const issueId = 'issuer-test-receipt';
const wrong = (code: string) => (code.startsWith('0') ? '1' : '0') + code.slice(1);

async function setup(t: TestContext) {
  let time = Date.UTC(2026, 11, 8);
  const fixture = await studentFixture({ deployment, now: () => time });
  t.after(() => fixture.close());
  const account = await fixture.signIn('consumer@example.test');
  return { ...fixture, account, now: () => time, advance: (ms: number) => { time += ms; } };
}

test('approved university OTP is account, email and commitment bound and grants a single pending credential', async (t) => {
  const f = await setup(t);
  assert.deepEqual((await f.status(f.account)).data, { state: 'unverified' });
  const email = '  Candidate@STUDENTS.EXAMPLE.TEST  ';
  assert.equal((await f.issue(f.account, email, leaf)).status, 202);
  const otp = f.code(email, 'student_eligibility');
  const otherAccount = await f.signIn('other@example.test');
  assert.equal((await f.verify(otherAccount, email, leaf, otp)).status, 401);
  assert.equal((await f.verify(f.account, 'other@students.example.test', leaf, otp)).status, 401);
  assert.equal((await f.verify(f.account, email, otherLeaf, otp)).status, 401);
  const result = await f.verify(f.account, email, leaf, otp);
  assert.equal(result.status, 202);
  assert.equal(result.data.state, 'pending_registration');
  assert.equal((await f.verify(f.account, email, leaf, otp)).status, 401);
  assert.deepEqual((await f.status(f.account)).data, result.data);
  const persisted = f.db.prepare('SELECT email_digest, commitment FROM student_credentials').get();
  assert.match(String(persisted?.email_digest), /^[a-f0-9]{64}$/);
  assert.equal(persisted?.commitment, leaf);
  assert.ok(!JSON.stringify(result.data).includes(leaf));
});

test('unapproved domains, deceptive suffixes, subdomains and unauthenticated requests are rejected', async (t) => {
  const f = await setup(t);
  for (const email of ['a@example.test', 'a@students.example.test.attacker.test', 'a@x.students.example.test',
    'a@xstudents.example.test']) {
    const result = await f.issue(f.account, email, leaf);
    assert.equal(result.status, 422);
    assert.equal(result.data.error?.code, 'STUDENT_DOMAIN_UNAPPROVED');
  }
  assert.equal((await f.request('/students/verification/request', { email: institutionalEmail, commitment: leaf })).status, 401);
  assert.equal((await f.request('/students/verification/verify', { email: institutionalEmail, commitment: leaf, code: '654321' })).status, 401);
  assert.equal((await f.request('/students/credential')).status, 401);
  assert.equal((await f.request('/students/credential/retry', {})).status, 401);
  assert.equal((await f.issue({ ...f.account, csrf: 'invalid' }, institutionalEmail, leaf)).status, 403);
  assert.equal((await f.retry(f.account)).status, 409);
});

test('OTP expiry, attempts, cooldown and request quotas are enforced', async (t) => {
  const f = await setup(t);
  await f.issue(f.account, institutionalEmail, leaf);
  const otp = f.code(institutionalEmail, 'student_eligibility');
  const cooldown = await f.issue(f.account, institutionalEmail, otherLeaf);
  assert.equal(cooldown.status, 429);
  assert.equal(cooldown.headers.get('Retry-After'), '60');
  for (let n = 0; n < 5; n++) assert.equal((await f.verify(f.account, institutionalEmail, leaf, wrong(otp))).status, 401);
  assert.equal((await f.verify(f.account, institutionalEmail, leaf, otp)).status, 401);
  f.advance(minute);
  assert.equal((await f.issue(f.account, institutionalEmail, leaf)).status, 202);
  f.advance(5 * minute);
  assert.equal((await f.verify(f.account, institutionalEmail, leaf)).status, 401);
  assert.equal((await f.issue(f.account, institutionalEmail, leaf)).status, 202);
  f.advance(minute);
  assert.equal((await f.issue(f.account, institutionalEmail, leaf)).status, 202);
  f.advance(minute);
  assert.equal((await f.issue(f.account, institutionalEmail, leaf)).status, 429);
  for (let n = 0; n < 10; n++) {
    assert.equal((await f.verify(f.account, institutionalEmail, leaf, wrong(f.code(institutionalEmail, 'student_eligibility')))).status,
      n < 8 ? 401 : 429);
  }
});

test('login OTP tables and mail purpose are separate from eligibility and delivery must succeed', async (t) => {
  const f = await setup(t);
  assert.equal((await f.request('/auth/otp/request', { email: institutionalEmail })).status, 202);
  assert.equal((await f.verify(f.account, institutionalEmail, leaf, f.code(institutionalEmail, 'login'))).status, 401);
  assert.equal((await f.issue(f.account, institutionalEmail, leaf)).status, 202);
  const otp = f.code(institutionalEmail, 'student_eligibility');
  const loginOtp = f.code(institutionalEmail, 'login');
  if (otp !== loginOtp) {
    assert.equal((await f.request('/auth/otp/verify', { email: institutionalEmail, code: otp })).status, 401);
    assert.equal((await f.verify(f.account, institutionalEmail, leaf, loginOtp)).status, 401);
  }
  assert.equal((await f.verify(f.account, institutionalEmail, leaf, otp)).status, 202);
  f.advance(minute);
  const another = 'failed@students.example.test';
  f.breakMail();
  assert.equal((await f.issue(f.account, another, otherLeaf)).status, 503);
  assert.equal((await f.verify(f.account, another, otherLeaf)).status, 401);
});

test('concurrent unique-email reservations and OTP reuse produce one credential and one issuance', async (t) => {
  const f = await setup(t);
  const other = await f.signIn('racer@example.test');
  await f.issue(f.account, institutionalEmail, leaf);
  const firstOtp = f.code(institutionalEmail, 'student_eligibility');
  await f.issue(other, institutionalEmail, otherLeaf);
  const responses = await Promise.all([
    f.verify(f.account, institutionalEmail, leaf, firstOtp),
    f.verify(other, institutionalEmail, otherLeaf),
    f.verify(f.account, institutionalEmail, leaf, firstOtp),
  ]);
  assert.deepEqual(responses.map((result) => result.status).sort(), [202, 401, 409]);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM student_credentials').get()?.n, 1);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM student_credential_issuances').get()?.n, 1);
});

test('duplicate commitment, malformed commitments and private request fields are rejected without logging', async (t) => {
  const f = await setup(t);
  const privateMarker = randomBytes(32).toString('hex');
  const witness = 'private synthetic Merkle witness';
  for (const commitment of ['ab', 'ab'.repeat(33), 'xz'.repeat(32), 'AB'.repeat(32), `0x${leaf}`]) {
    assert.equal((await f.issue(f.account, institutionalEmail, commitment)).status, 400);
  }
  assert.equal((await f.request('/students/verification/request',
    { email: institutionalEmail, commitment: leaf, secret: privateMarker, path: witness }, f.account)).status, 400);
  await f.issue(f.account, institutionalEmail, leaf);
  const otp = f.code(institutionalEmail, 'student_eligibility');
  await f.verify(f.account, institutionalEmail, leaf);
  const other = await f.signIn('another@example.test');
  const anotherEmail = 'another@students.example.test';
  await f.issue(other, anotherEmail, leaf);
  assert.equal((await f.verify(other, anotherEmail, leaf)).status, 409);
  assert.equal((await f.request('/students/credential/retry', { commitment: otherLeaf }, f.account)).status, 400);
  const logged = JSON.stringify(f.logs);
  for (const marker of [privateMarker, witness, otp, institutionalEmail, leaf]) assert.ok(!logged.includes(marker));
});

test('submission failures are retryable and a lost acknowledgement reconciles from confirmed state', async (t) => {
  const f = await setup(t);
  await f.issue(f.account, institutionalEmail, leaf);
  const verified = await f.verify(f.account, institutionalEmail, leaf);
  let registered = false;
  let submissions = 0;
  const issuer: StudentIssuer = {
    deployment, async inspect() { return { registered, full: false, block }; },
    async submit(commitment) {
      assert.equal(commitment, leaf);
      submissions++;
      throw new Error('Synthetic lost response');
    },
  };
  const worker = createStudentIssuance(f.db, issuer, f.now);
  await worker.processOne();
  assert.equal((await f.status(f.account)).data.failure, 'submission_unavailable');
  await f.retry(f.account);
  assert.equal(await worker.processOne(), false);
  f.advance(minute);
  await worker.processOne();
  assert.equal(submissions, 1);
  registered = true;
  f.advance(minute);
  await worker.processOne();
  const current = (await f.status(f.account)).data;
  assert.equal(current.id, verified.data.id);
  assert.equal(current.state, 'confirmed');
  assert.equal(current.confirmedBlockHash, block.hash);
  assert.equal(current.txId, null);
  assert.deepEqual((await f.retry(f.account)).data, current);
  assert.equal(await worker.processOne(), false);
  assert.equal(submissions, 1);
});

test('a submitted credential survives restart, times out, and retries its original leaf once per lease', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'portkey-b4-test-'));
  const path = join(directory, 'backend.sqlite');
  let time = Date.UTC(2026, 11, 8);
  const settings = { path, deployment, authKey: randomBytes(32), emailKey: randomBytes(32), now: () => time };
  let f: Awaited<ReturnType<typeof studentFixture>> | undefined;
  let registered = false;
  const leaves: string[] = [];
  const issuer: StudentIssuer = {
    deployment, async inspect() { return { registered, full: false, block }; },
    async submit(commitment) {
      leaves.push(commitment);
      return issueId + leaves.length;
    },
  };
  try {
    f = await studentFixture(settings);
    const account = await f.signIn('restart@example.test');
    await f.issue(account, institutionalEmail, leaf);
    const { data: initial } = await f.verify(account, institutionalEmail, leaf);
    await createStudentIssuance(f.db, issuer, settings.now).processOne();
    assert.equal((await f.status(account)).data.state, 'submitted');
    await f.close();
    f = undefined;
    f = await studentFixture(settings);
    assert.equal((await f.status(account)).data.txId, issueId + '1');
    time += 3 * minute;
    const second = openDatabase(path);
    try {
      const worker = createStudentIssuance(f.db, issuer, settings.now);
      const otherWorker = createStudentIssuance(second, issuer, settings.now);
      await worker.processOne();
      assert.equal((await f.status(account)).data.failure, 'confirmation_timeout');
      time += 18 * minute;
      await Promise.all([f.retry(account), f.retry(account)]);
      assert.deepEqual((await Promise.all([worker.processOne(), otherWorker.processOne()])).sort(), [false, true]);
      assert.deepEqual(leaves, [leaf, leaf]);
      registered = true;
      time += minute;
      await worker.processOne();
      const { data } = await f.status(account);
      assert.equal(data.id, initial.id);
      assert.equal(data.state, 'confirmed');
      assert.equal(data.txId, issueId + '2');
    } finally {
      second.close();
    }
  } finally {
    await f?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('confirmed tree exhaustion is terminal and a known commitment still reconciles in a full tree', async (t) => {
  const f = await setup(t);
  const other = await f.signIn('capacity@example.test');
  await f.issue(f.account, institutionalEmail, leaf);
  await f.verify(f.account, institutionalEmail, leaf);
  const otherEmail = 'capacity@students.example.test';
  await f.issue(other, otherEmail, otherLeaf);
  await f.verify(other, otherEmail, otherLeaf);
  const worker = createStudentIssuance(f.db, {
    deployment,
    async inspect(commitment) { return { registered: commitment === leaf, full: true, block }; },
    async submit() { assert.fail('A full tree cannot receive submissions'); },
  }, f.now);
  await worker.processOne();
  await worker.processOne();
  assert.equal((await f.status(f.account)).data.state, 'confirmed');
  assert.equal((await f.retry(other)).data.failure, 'tree_full');
  assert.equal((await f.status(other)).data.state, 'terminal_failure');
  assert.equal(await worker.processOne(), false);
});
