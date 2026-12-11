import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { chargeQuota } from './auth.ts';
import { emailSchema } from './config.ts';
import { transaction } from './db.ts';
import { ApiError, secureEqual } from './http.ts';
import type { Mailer } from './mail.ts';
import { generateOtp, keyedDigest, minute, otpLifetime, otpRateWindow, resendCooldown } from './otp.ts';

const commitment = z.string().regex(/^[a-f0-9]{64}$/);
const requestFields = { email: emailSchema, commitment };
export const studentChallengeRequest = z.strictObject(requestFields);
export const studentChallengeVerification = z.strictObject({ ...requestFields, code: z.string().regex(/^[0-9]{6}$/) });
export const credentialRetryRequest = z.strictObject({});

const statusQuery = `
  SELECT c.id, i.state, i.tx_id AS txId, i.confirmed_block_hash AS confirmedBlockHash,
    i.confirmed_block_height AS confirmedBlockHeight, i.failure
  FROM student_credentials c JOIN student_credential_issuances i ON i.credential_id = c.id
  WHERE c.account_id = ?
`;
type CredentialStatusRow = {
  id: string;
  state: string;
  txId: string | null;
  confirmedBlockHash: string | null;
  confirmedBlockHeight: number | null;
  failure: string | null;
};

export type StudentEligibilityOptions = {
  domains: readonly string[];
  emailKey: Buffer;
  deployment: string;
};

export function pinStudentCredentialConfiguration(db: DatabaseSync, authKey: Buffer, options: StudentEligibilityOptions) {
  if (options.emailKey.length !== 32 || secureEqual(options.emailKey.toString('hex'), authKey.toString('hex'))) {
    throw new Error('Student email deduplication requires an independent 32-byte key');
  }
  const keyCheck = keyedDigest(options.emailKey, 'portkey-student-deduplication-key-v1');
  transaction(db, () => {
    db.prepare('INSERT INTO student_credential_configuration VALUES (1, ?, ?) ON CONFLICT DO NOTHING')
      .run(options.deployment, keyCheck);
    const stored = db.prepare('SELECT deployment, key_check FROM student_credential_configuration').get();
    if (stored?.deployment !== options.deployment || !secureEqual(String(stored.key_check), keyCheck)) {
      throw new Error('Student credential configuration does not match this database');
    }
  });
}

export function createStudentEligibility(db: DatabaseSync, mailer: Mailer, authKey: Buffer,
  options: StudentEligibilityOptions, now: () => number) {
  pinStudentCredentialConfiguration(db, authKey, options);
  const domains = new Set(options.domains);

  function digestEmail(email: string) {
    if (!domains.has(email.slice(email.lastIndexOf('@') + 1))) {
      throw new ApiError(422, 'STUDENT_DOMAIN_UNAPPROVED', 'Use an approved student email domain');
    }
    return keyedDigest(options.emailKey, 'portkey-student-email-v1', email);
  }

  function challengeDigest(accountId: string, emailDigest: string, leaf: string, id: string, code: string) {
    return keyedDigest(authKey, 'portkey-student-otp-v1', accountId, emailDigest, leaf, id, code);
  }

  function throttle(kind: 'issue' | 'verify', accountId: string, emailDigest: string, ip: string, time: number) {
    db.prepare('DELETE FROM rate_limits WHERE window_start < ?').run(time - 120 * minute);
    return chargeQuota(db, `student-${kind}-ip`, keyedDigest(authKey, 'ip', ip), time, otpRateWindow, kind === 'issue' ? 20 : 60)
      && chargeQuota(db, `student-${kind}-account`, accountId, time, otpRateWindow, kind === 'issue' ? 5 : 15)
      && chargeQuota(db, `student-${kind}-email`, emailDigest, time, otpRateWindow, kind === 'issue' ? 5 : 15);
  }

  function quotaRetry(time: number) {
    return Math.ceil((otpRateWindow - time % otpRateWindow) / 1_000);
  }

  function rateLimited(retry: number) {
    return new ApiError(429, 'STUDENT_OTP_RATE_LIMITED', 'Try again later', retry);
  }

  async function request(accountId: string, input: z.infer<typeof studentChallengeRequest>, ip: string) {
    const { email, commitment: leaf } = input;
    const emailDigest = digestEmail(email);
    const time = now();
    const id = randomUUID();
    const code = generateOtp();
    const retry = transaction(db, () => {
      if (!throttle('issue', accountId, emailDigest, ip, time)) return quotaRetry(time);
      db.prepare('DELETE FROM student_verification_challenges WHERE expires_at <= ?').run(time);
      const prior = db.prepare('SELECT requested_at FROM student_verification_challenges WHERE account_id = ?').get(accountId);
      if (prior && time - Number(prior.requested_at) < resendCooldown) {
        return Math.ceil((Number(prior.requested_at) + resendCooldown - time) / 1_000);
      }
      db.prepare(`
        INSERT INTO student_verification_challenges
          (account_id, id, email_digest, commitment, otp_digest, requested_at, expires_at, attempts_left)
        VALUES (?, ?, ?, ?, ?, ?, ?, 5)
        ON CONFLICT (account_id) DO UPDATE SET id=excluded.id, email_digest=excluded.email_digest,
          commitment=excluded.commitment, otp_digest=excluded.otp_digest, requested_at=excluded.requested_at,
          expires_at=excluded.expires_at, attempts_left=5, delivered_at=NULL, consumed_at=NULL
      `).run(accountId, id, emailDigest, leaf, challengeDigest(accountId, emailDigest, leaf, id, code), time, time + otpLifetime);
      return 0;
    });
    if (retry) throw rateLimited(retry);
    try {
      await mailer.sendOtp(email, code, 'student_eligibility');
    } catch {
      db.prepare('UPDATE student_verification_challenges SET consumed_at = ? WHERE id = ?').run(now(), id);
      throw new ApiError(503, 'EMAIL_UNAVAILABLE', 'Email delivery is unavailable');
    }
    db.prepare('UPDATE student_verification_challenges SET delivered_at = ? WHERE id = ?').run(now(), id);
  }

  function verify(accountId: string, input: z.infer<typeof studentChallengeVerification>, ip: string) {
    const { email, commitment: leaf, code } = input;
    const emailDigest = digestEmail(email);
    const time = now();
    const outcome = transaction(db, () => {
      if (!throttle('verify', accountId, emailDigest, ip, time)) return 'limited';
      const challenge = db.prepare(`
        SELECT id, otp_digest FROM student_verification_challenges
        WHERE account_id = ? AND delivered_at IS NOT NULL AND consumed_at IS NULL AND expires_at > ? AND attempts_left > 0
      `).get(accountId, time);
      const expected = challengeDigest(accountId, emailDigest, leaf, String(challenge?.id ?? ''), code);
      const matches = secureEqual(expected, String(challenge?.otp_digest ?? '0'.repeat(64)));
      if (!challenge) return 'invalid';
      if (!matches) {
        db.prepare('UPDATE student_verification_challenges SET attempts_left = attempts_left - 1 WHERE id = ?')
          .run(String(challenge.id));
        return 'invalid';
      }
      db.prepare('UPDATE student_verification_challenges SET consumed_at = ? WHERE id = ?').run(time, String(challenge.id));
      const id = randomUUID();
      const inserted = db.prepare(`
        INSERT INTO student_credentials (id, account_id, email_digest, commitment, verified_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
      `).run(id, accountId, emailDigest, leaf, time);
      if (!inserted.changes) {
        return db.prepare('SELECT 1 FROM student_credentials WHERE account_id=? AND email_digest=? AND commitment=?')
          .get(accountId, emailDigest, leaf) ? 'ok' : 'conflict';
      }
      db.prepare(`
        INSERT INTO student_credential_issuances (credential_id, state, next_attempt_at)
        VALUES (?, 'pending_registration', ?)
      `).run(id, time);
      return 'ok';
    });
    if (outcome === 'limited') throw rateLimited(quotaRetry(time));
    if (outcome === 'invalid') throw new ApiError(401, 'STUDENT_OTP_INVALID', 'Invalid or expired student code');
    if (outcome === 'conflict') throw new ApiError(409, 'STUDENT_CREDENTIAL_CONFLICT', 'Unable to reserve this credential');
    return status(accountId);
  }

  function status(accountId: string) {
    const credential = db.prepare(statusQuery).get(accountId) as CredentialStatusRow | undefined;
    return credential ? { ...credential, deployment: options.deployment } : { state: 'unverified' };
  }

  function retry(accountId: string) {
    const current = status(accountId);
    if (!('id' in current)) throw new ApiError(409, 'STUDENT_VERIFICATION_REQUIRED', 'Verify a student email first');
    const time = now();
    db.prepare(`
      UPDATE student_credential_issuances SET next_attempt_at = ?
      WHERE credential_id = ? AND state = 'retryable_failure' AND lease_token IS NULL AND resubmit_after <= ?
    `).run(time, String(current.id), time);
    return status(accountId);
  }

  return { request, verify, status, retry };
}
