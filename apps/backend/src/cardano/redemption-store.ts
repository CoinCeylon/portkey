import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { transaction } from '../db.ts';
import type { PreparedRedemption, RedemptionBinding } from '../ticket-redemption.ts';
import type { CardanoOwnershipPoint } from '../ticket-ownership.ts';
import { redemptionLeaseToken } from '../gate-redemption.ts';
import { relayerBusy } from './relayer-reservations.ts';
import type { BuiltRedemption } from './redemption-transaction.ts';

type Lease = { starts_at: string; ends_at: string; state: string; prepared_tx_id: string | null; submission_ref: string | null;
  valid_until: number | null; lease_until: number };
type StoredRow = { transaction_id: string; signed_tx: string; valid_until: number; binding_json: string; evidence_json: string };
export type StoredRedemption = BuiltRedemption & { preparationPoint: CardanoOwnershipPoint };

export function createRedemptionStore(db: DatabaseSync, now: () => number) {
  const authorization = db.prepare(`
    SELECT e.starts_at, e.ends_at, r.state, r.prepared_tx_id, r.submission_ref, r.valid_until, r.lease_until
    FROM gate_redemptions r
    JOIN gate_checkins c ON c.id = r.check_in_id
    JOIN gate_windows e ON e.id = c.event_id
    JOIN ticket_tiers t ON t.id = c.tier_id AND t.event_id = e.id
    WHERE r.attempt_id = ? AND c.id = ? AND r.lease_token = ? AND r.lease_until > ?
      AND c.destination_genesis_hash = ? AND c.policy_id = ? AND c.asset_name_hex = ?
      AND c.event_id = ? AND c.tier_id = ? AND c.owner_payment_key_hash = ?
      AND c.ownership_block_height = ? AND c.ownership_block_hash = ? AND c.ownership_observed_at = ?
  `);
  const read = db.prepare('SELECT * FROM cardano_redemption_transactions WHERE attempt_id = ? AND check_in_id = ?');
  const admissionQuery = db.prepare(`
    SELECT e.starts_at, e.ends_at FROM gate_checkins c JOIN gate_windows e ON e.id = c.event_id
    WHERE c.id = ? AND e.id = ? AND c.tier_id = ?
  `);
  function admissionOpen(binding: RedemptionBinding) {
    const row = admissionQuery.get(binding.checkInId, binding.eventId, binding.tierId) as Pick<Lease, 'starts_at' | 'ends_at'> | undefined;
    const time = now();
    return !!row && Date.parse(row.starts_at) <= time && time < Date.parse(row.ends_at);
  }
  const insert = db.prepare(`
    INSERT INTO cardano_redemption_transactions
      (attempt_id, check_in_id, transaction_id, signed_tx, valid_until, binding_json, evidence_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const submissionRef = (binding: RedemptionBinding) => 'cardano-redemption:' + binding.attemptId;
  const envelope = (binding: RedemptionBinding, stored: BuiltRedemption): PreparedRedemption => ({
    submissionRef: submissionRef(binding), transactionId: stored.transactionId, validUntilUnixMs: stored.validUntilUnixMs,
  });

  function requireLease(binding: RedemptionBinding, signal: AbortSignal, prepared?: PreparedRedemption) {
    signal.throwIfAborted();
    const time = now();
    const point = binding.reservedOwnership;
    const lease = authorization.get(binding.attemptId, binding.checkInId, redemptionLeaseToken(signal) ?? '', time,
      binding.ticket.destinationGenesisHash, binding.ticket.policyId, binding.ticket.assetNameHex,
      binding.eventId, binding.tierId, binding.ownerPaymentKeyHash,
      point.blockHeight, point.blockHash, point.observedAtUnixMs) as Lease | undefined;
    const starts = Date.parse(lease?.starts_at ?? '');
    const ends = Date.parse(lease?.ends_at ?? '');
    if (!lease || !(starts <= time && time < ends)) throw new Error('Redemption lease or admission window is closed');
    if (prepared ? lease.state !== 'redemption_submitting' || lease.prepared_tx_id !== prepared.transactionId ||
        lease.submission_ref !== prepared.submissionRef || lease.valid_until !== prepared.validUntilUnixMs ||
        time >= prepared.validUntilUnixMs : lease.prepared_tx_id !== null || lease.state !== 'pending_redemption') {
      throw new Error('Redemption is outside the authorized lifecycle');
    }
    return { ends, authorizationUntil: Math.min(ends, lease.lease_until, prepared?.validUntilUnixMs ?? Infinity) };
  }

  function get(binding: RedemptionBinding, prepared?: PreparedRedemption): StoredRedemption | undefined {
    const row = read.get(binding.attemptId, binding.checkInId) as StoredRow | undefined;
    if (!row) return;
    if (!isDeepStrictEqual(JSON.parse(row.binding_json), binding) || (prepared &&
      (prepared.submissionRef !== submissionRef(binding) || prepared.transactionId !== row.transaction_id ||
      prepared.validUntilUnixMs !== row.valid_until))) throw new Error('The saved redemption binding differs');
    return { ...JSON.parse(row.evidence_json), transactionId: row.transaction_id, signedTx: row.signed_tx, validUntilUnixMs: row.valid_until };
  }

  function persist(binding: RedemptionBinding, built: StoredRedemption, signal: AbortSignal) {
    return transaction(db, () => {
      const { ends } = requireLease(binding, signal);
      const saved = get(binding);
      if (saved) return envelope(binding, saved);
      if (relayerBusy(db, now()) || built.validUntilUnixMs > ends || built.validUntilUnixMs <= now() ||
          !/^[0-9a-f]{64}$/.test(built.transactionId) || !/^(?:[0-9a-f]{2}){1,16384}$/.test(built.signedTx)) {
        throw new Error('Relayer is busy or the prepared transaction is invalid');
      }
      const { transactionId, signedTx, validUntilUnixMs, ...evidence } = built;
      insert.run(binding.attemptId, binding.checkInId, transactionId, signedTx, validUntilUnixMs,
        JSON.stringify(binding), JSON.stringify(evidence));
      return envelope(binding, built);
    });
  }

  return { get, persist, envelope, requireLease, admissionOpen };
}
