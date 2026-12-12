import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './db.ts';
import { ApiError, secureEqual } from './http.ts';
import type { Mailer } from './mail.ts';
import { generateOtp, keyedDigest, minute, otpLifetime, otpRateWindow as rateWindow, resendCooldown } from './otp.ts';

const sessionLifetime = 24 * 60 * minute;
const opaquePattern = /^[A-Za-z0-9_-]{43}$/;

type User = { id: string; email: string };
type Identity = User & { tokenHash: string; csrfToken: string };

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function chargeQuota(db: DatabaseSync, bucket: string, subject: string, now: number, window: number, limit: number) {
  const start = now - (now % window);
  return Boolean(db.prepare(`
    INSERT INTO rate_limits (bucket, subject, window_start, count) VALUES (?, ?, ?, 1)
    ON CONFLICT (bucket, subject, window_start) DO UPDATE SET count = count + 1
    WHERE count < ? RETURNING count
  `).get(bucket, subject, start, limit));
}

export function createAuth(db: DatabaseSync, key: Buffer, secureCookies: boolean, mailer: Mailer, now: () => number) {
  const cookieName = secureCookies ? '__Host-portkey_session' : 'portkey_session';
  const cookie = { httpOnly: true, secure: secureCookies, sameSite: 'strict', path: secureCookies ? '/' : '/api/v1' } as const;
  const digest = (domain: string, ...parts: string[]) =>
    keyedDigest(key, domain, ...parts);

  function throttle(kind: 'issue' | 'verify', emailKey: string, ip: string, time: number) {
    db.prepare('DELETE FROM rate_limits WHERE window_start < ?').run(time - 2 * 60 * minute);
    const ipAllowed = chargeQuota(db, `otp-${kind}-ip`, digest('ip', ip), time, rateWindow, kind === 'issue' ? 20 : 60);
    if (!ipAllowed) return false;
    return chargeQuota(db, `otp-${kind}-email`, emailKey, time, rateWindow, kind === 'issue' ? 5 : 15);
  }

  async function requestOtp(email: string, ip: string) {
    const time = now();
    const emailKey = digest('email', email);
    const id = randomUUID();
    const code = generateOtp();
    const retry = transaction(db, () => {
      if (!throttle('issue', emailKey, ip, time)) return Math.ceil((rateWindow - time % rateWindow) / 1_000);
      db.prepare('DELETE FROM otp_challenges WHERE expires_at <= ?').run(time);
      const prior = db.prepare('SELECT requested_at FROM otp_challenges WHERE email_key = ?').get(emailKey);
      if (prior && time - Number(prior.requested_at) < resendCooldown) {
        return Math.ceil((Number(prior.requested_at) + resendCooldown - time) / 1_000);
      }
      db.prepare(`
        INSERT INTO otp_challenges (email_key, id, digest, requested_at, expires_at, attempts_left)
        VALUES (?, ?, ?, ?, ?, 5)
        ON CONFLICT (email_key) DO UPDATE SET id=excluded.id, digest=excluded.digest,
          requested_at=excluded.requested_at, expires_at=excluded.expires_at, attempts_left=5, delivered_at=NULL, consumed_at=NULL
      `).run(emailKey, id, digest('otp', emailKey, id, code), time, time + otpLifetime);
      return 0;
    });
    if (retry) throw new ApiError(429, 'OTP_RATE_LIMITED', 'Try again later', retry);

    try {
      await mailer.sendOtp(email, code);
    } catch {
      db.prepare('UPDATE otp_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL').run(now(), id);
      throw new ApiError(503, 'EMAIL_UNAVAILABLE', 'Email delivery is unavailable');
    }
    db.prepare('UPDATE otp_challenges SET delivered_at = ? WHERE id = ?').run(now(), id);
  }

  function verifyOtp(email: string, code: string, ip: string) {
    const time = now();
    const emailKey = digest('email', email);
    const token = newToken();
    const tokenHash = hashToken(token);
    const outcome = transaction(db, () => {
      if (!throttle('verify', emailKey, ip, time)) return 'limited' as const;
      const challenge = db.prepare(`
        SELECT id, digest FROM otp_challenges
        WHERE email_key = ? AND delivered_at IS NOT NULL AND consumed_at IS NULL AND expires_at > ? AND attempts_left > 0
      `).get(emailKey, time);
      const expected = digest('otp', emailKey, String(challenge?.id ?? ''), code);
      const matches = secureEqual(expected, String(challenge?.digest ?? '0'.repeat(64)));
      if (!challenge) return 'invalid' as const;
      if (!matches) {
        db.prepare('UPDATE otp_challenges SET attempts_left = attempts_left - 1 WHERE id = ?').run(String(challenge.id));
        return 'invalid' as const;
      }
      db.prepare('UPDATE otp_challenges SET consumed_at = ? WHERE id = ?').run(time, String(challenge.id));
      db.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?) ON CONFLICT (email) DO NOTHING')
        .run(randomUUID(), email, time);
      const user = db.prepare('SELECT id, email FROM users WHERE email = ?').get(email) as User;
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(time);
      db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
        .run(tokenHash, user.id, time + sessionLifetime);
      return user;
    });
    if (outcome === 'limited') {
      throw new ApiError(429, 'OTP_RATE_LIMITED', 'Try again later', Math.ceil((rateWindow - time % rateWindow) / 1_000));
    }
    if (outcome === 'invalid') throw new ApiError(401, 'OTP_INVALID', 'Invalid or expired code');
    return { token, identity: { ...outcome, tokenHash, csrfToken: digest('csrf', token) } };
  }

  function read(req: Request): Identity | undefined {
    const cookies = req.get('Cookie')?.split(';').map((part) => part.trim()) ?? [];
    const matching = cookies.filter((part) => part.startsWith(`${cookieName}=`));
    if (matching.length !== 1) return;
    const token = matching[0].slice(cookieName.length + 1);
    if (!opaquePattern.test(token)) return;
    const tokenHash = hashToken(token);
    const user = db.prepare(`
      SELECT users.id, users.email FROM sessions JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = ? AND sessions.expires_at > ?
    `).get(tokenHash, now()) as User | undefined;
    if (user) return { ...user, tokenHash, csrfToken: digest('csrf', token) };
  }

  function requireIdentity(req: Request, write = false): Identity {
    const identity = read(req);
    if (!identity) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    if (write && !secureEqual(identity.csrfToken, req.get('X-CSRF-Token') ?? '')) {
      throw new ApiError(403, 'CSRF_INVALID', 'A valid CSRF token is required');
    }
    return identity;
  }

  function account(identity: Identity) {
    const organiser = Boolean(db.prepare('SELECT 1 FROM organiser_profiles WHERE user_id = ?').get(identity.id));
    const scanner = Boolean(db.prepare(`
      SELECT 1 FROM events WHERE owner_id = ?
      UNION ALL SELECT 1 FROM event_staff WHERE user_id = ? AND role = 'scanner'
      LIMIT 1
    `).get(identity.id, identity.id));
    return { id: identity.id, email: identity.email, portals: { consumer: true, organiser, scanner } };
  }

  function limitRequests(bucket: string, identity: Identity, ip: string, accountLimit: number, ipLimit: number,
    code = 'PURCHASE_RATE_LIMITED') {
    const time = now();
    const allowed = transaction(db, () => {
      db.prepare('DELETE FROM rate_limits WHERE window_start < ?').run(time - 2 * 60 * minute);
      return chargeQuota(db, `${bucket}-account`, digest('account', identity.id), time, minute, accountLimit) &&
        chargeQuota(db, `${bucket}-ip`, digest('ip', ip), time, minute, ipLimit);
    });
    if (!allowed) {
      throw new ApiError(429, code, 'Try again later', Math.ceil((minute - time % minute) / 1_000));
    }
  }

  return {
    requestOtp, verifyOtp, read, requireIdentity, account, limitRequests,
    setCookie: (res: Response, token: string) => res.cookie(cookieName, token, { ...cookie, maxAge: sessionLifetime }),
    revoke(res: Response, identity: Identity) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(identity.tokenHash);
      res.clearCookie(cookieName, cookie);
    },
  };
}
