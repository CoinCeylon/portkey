import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CardanoDataSignature, CardanoWalletChallenge } from '../../../packages/shared-types/wallet-signature.ts';
import { parseCardanoPaymentAddress } from './cardano-address.ts';
import { ApiError } from './http.ts';
import { minute } from './otp.ts';
import { verifyCardanoWalletSignature } from './wallet-signature.ts';

const lifetime = 5 * minute;
const maxChallenges = 10_000;
const maxAttempts = 5;

type Session = { id: string; tokenHash: string };
export type WalletChallengeBinding = {
  purpose: string;
  addressHex: string;
  paymentKeyHash: string;
  destinationGenesisHash: string;
  context: Readonly<Record<string, string | number>>;
};
type ChallengeRow = {
  id: string;
  address_hex: string;
  payment_key_hash: string;
  payload: Uint8Array;
  created_at: number;
  expires_at: number;
  consumed_at: number | null;
  attempts_left: number;
};

function encodePayload(binding: WalletChallengeBinding, nonce: string, createdAtUnixMs: number, expiresAtUnixMs: number) {
  const { purpose, addressHex, paymentKeyHash, destinationGenesisHash, context } = binding;
  const orderedContext = Object.fromEntries(Object.keys(context).sort().map((key) => [key, context[key]]));
  return Buffer.from(JSON.stringify({
    domain: 'portkey:wallet-challenge', version: 1, purpose, nonce, createdAtUnixMs, expiresAtUnixMs,
    addressHex, paymentKeyHash, destinationGenesisHash, context: orderedContext,
  }));
}

export function createWalletChallenges(db: DatabaseSync, now: () => number) {
  const session = db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND user_id = ? AND expires_at > ?');
  const challenge = db.prepare('SELECT * FROM wallet_challenges WHERE id = ? AND session_hash = ? AND purpose = ?');
  const expired = db.prepare('DELETE FROM wallet_challenges WHERE expires_at <= ?');
  const capacity = db.prepare('SELECT 1 FROM wallet_challenges LIMIT 1 OFFSET ?');
  const insert = db.prepare(`
    INSERT INTO wallet_challenges
      (id, session_hash, purpose, address_hex, payment_key_hash, payload, created_at, expires_at, attempts_left)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const failAttempt = db.prepare(`
    UPDATE wallet_challenges SET attempts_left = attempts_left - 1
    WHERE id = ? AND consumed_at IS NULL AND attempts_left > 0 AND expires_at > ?
  `);
  const markConsumed = db.prepare(`
    UPDATE wallet_challenges SET consumed_at = ?
    WHERE id = ? AND consumed_at IS NULL AND attempts_left > 0 AND expires_at > ?
  `);

  function requireSession(identity: Session, time: number) {
    if (!session.get(identity.tokenHash, identity.id, time)) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue');
    }
  }

  function requireActive(identity: Session, purpose: string, id: string, time: number) {
    requireSession(identity, time);
    const row = challenge.get(id, identity.tokenHash, purpose) as ChallengeRow | undefined;
    if (!row) throw new ApiError(403, 'WALLET_CHALLENGE_INVALID', 'Wallet challenge is unavailable for this session and operation');
    if (row.consumed_at !== null) throw new ApiError(409, 'WALLET_CHALLENGE_REPLAYED', 'Wallet challenge was already used');
    if (row.expires_at <= time) throw new ApiError(410, 'WALLET_CHALLENGE_EXPIRED', 'Wallet challenge has expired');
    if (row.attempts_left === 0) {
      throw new ApiError(429, 'WALLET_CHALLENGE_ATTEMPTS_EXHAUSTED', 'Request a new wallet challenge');
    }
    return row;
  }

  return {
    /** Run inside the operation's transaction after checking its authoritative context. */
    issue(identity: Session, binding: WalletChallengeBinding): CardanoWalletChallenge {
      const time = now();
      requireSession(identity, time);
      if (parseCardanoPaymentAddress(binding.addressHex)?.paymentKeyHash !== binding.paymentKeyHash) {
        throw new ApiError(403, 'WALLET_ADDRESS_MISMATCH', 'Wallet address does not match the required payment key');
      }
      expired.run(time);
      if (capacity.get(maxChallenges - 1)) {
        throw new ApiError(503, 'WALLET_CHALLENGE_CAPACITY', 'Wallet challenges are temporarily unavailable');
      }
      // The random nonce doubles as the challenge ID. Its session association stays in SQLite.
      const id = randomBytes(32).toString('hex');
      const expiry = time + lifetime;
      const payload = encodePayload(binding, id, time, expiry);
      insert.run(id, identity.tokenHash, binding.purpose, binding.addressHex, binding.paymentKeyHash, payload, time, expiry, maxAttempts);
      return { challengeId: id, payloadHex: payload.toString('hex'), addressHex: binding.addressHex, expiresAtUnixMs: expiry };
    },

    verify(identity: Session, purpose: string, id: string, proof: CardanoDataSignature) {
      const row = requireActive(identity, purpose, id, now());
      const result = verifyCardanoWalletSignature({
        ...proof, addressHex: row.address_hex, expectedPayload: row.payload, expectedPaymentKeyHash: row.payment_key_hash,
      });
      if (!result) {
        failAttempt.run(id, now());
        throw new ApiError(403, 'WALLET_PROOF_INVALID', 'Wallet signature did not verify');
      }
      return {
        addressHex: row.address_hex,
        /** Operation context from the exact server-issued bytes that passed verification. */
        get signedBinding(): unknown { return JSON.parse(Buffer.from(row.payload).toString('utf8')); },
        /** Run in the same write transaction as the authorized operation. */
        consume(binding: WalletChallengeBinding): undefined {
          const time = now();
          const current = requireActive(identity, purpose, id, time);
          const payload = encodePayload(binding, id, current.created_at, current.expires_at);
          if (!payload.equals(current.payload) || !payload.equals(row.payload)) {
            throw new ApiError(403, 'WALLET_CHALLENGE_INVALID', 'Wallet challenge does not match the operation');
          }
          if (markConsumed.run(time, id, time).changes !== 1) throw new Error('Unable to consume wallet challenge');
        },
      };
    },
  };
}
