import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import type { GateRedemptionConfirmation, GateRedemptionFailure, GateRedemptionState } from '../../../packages/shared-types/gate-checkin.ts';
import { transaction } from './db.ts';
import { requireFreshOwnership, requireOwnershipAtLeast, ticketRouteSchema, withCardanoDeadline,
  type CardanoOwnershipPoint, type TicketRoute } from './ticket-ownership.ts';
import { redemptionInspectionSchema, redemptionPreparationSchema, redemptionReconciliationSchema, redemptionSubmissionSchema,
  type PreparedRedemption, type RedemptionBinding, type TicketRedemptionProvider } from './ticket-redemption.ts';

const leaseMs = 30_000;
const retryMs = 30_000;
const pollMs = 5_000;

const leaseTokens = new WeakMap<AbortSignal, string>();
export const redemptionLeaseToken = (signal: AbortSignal) => leaseTokens.get(signal);

function underLease<T>(job: Job, operation: (signal: AbortSignal) => Promise<T>, timeoutMs?: number) {
  return withCardanoDeadline((signal) => {
    leaseTokens.set(signal, job.lease);
    return operation(signal);
  }, timeoutMs);
}

export interface GateRedemptionOptions {
  route: TicketRoute;
  minimumConfirmations: number;
  preparationTimeoutMs?: number;
  provider: TicketRedemptionProvider;
}

interface Reservation {
  id: string;
  destination_genesis_hash: string;
  policy_id: string;
  asset_name_hex: string;
  event_id: string;
  tier_id: string;
  owner_payment_key_hash: string;
  ownership_block_height: number;
  ownership_block_hash: string;
  ownership_observed_at: number;
  attempt_id: string | null;
  prepared_tx_id: string | null;
  submission_ref: string | null;
  valid_until: number | null;
  prepared_after_height: number | null;
  submission_started_at: number | null;
  observed_height: number | null;
  observed_hash: string | null;
  observed_at: number | null;
}

type Job = { row: Reservation; binding: RedemptionBinding; lease: string };
type Outcome = {
  state: GateRedemptionState;
  failure?: GateRedemptionFailure;
  observation?: CardanoOwnershipPoint;
  confirmation?: GateRedemptionConfirmation;
  reconciledAt?: number;
  delay?: number;
};

export function createGateRedemption(db: DatabaseSync, options?: GateRedemptionOptions, now = Date.now) {
  const route = ticketRouteSchema.safeParse(options?.route);
  if (!options?.provider || !route.success || !Number.isSafeInteger(options.minimumConfirmations) ||
      options.minimumConfirmations < 1) {
    return { enabled: false, async processOne() { return false; } };
  }
  const { destinationGenesisHash, policyId } = route.data;
  const { provider, minimumConfirmations, preparationTimeoutMs } = options;
  if (preparationTimeoutMs !== undefined && (!Number.isSafeInteger(preparationTimeoutMs) ||
      preparationTimeoutMs < 1 || preparationTimeoutMs > 15_000)) {
    return { enabled: false, async processOne() { return false; } };
  }
  const due = db.prepare(`
    SELECT c.*, r.attempt_id, r.prepared_tx_id, r.submission_ref, r.valid_until, r.prepared_after_height,
      r.submission_started_at, r.observed_height, r.observed_hash, r.observed_at
    FROM gate_checkins c LEFT JOIN gate_redemptions r ON r.check_in_id = c.id
    WHERE c.destination_genesis_hash = ? AND c.policy_id = ?
      AND (r.state IS NULL OR r.state IN (
        'pending_redemption', 'redemption_prepared', 'redemption_submitting', 'redemption_submitted', 'redemption_uncertain'
      ))
      AND COALESCE(r.next_attempt_at, c.created_at) <= ?
      AND (r.lease_until IS NULL OR r.lease_until <= ?)
    ORDER BY COALESCE(r.next_attempt_at, c.created_at), c.id LIMIT 1
  `);
  const take = db.prepare(`
    INSERT INTO gate_redemptions (check_in_id, attempt_id, state, next_attempt_at, lease_token, lease_until)
    VALUES (?, ?, 'pending_redemption', ?, ?, ?)
    ON CONFLICT (check_in_id) DO UPDATE SET lease_token = excluded.lease_token, lease_until = excluded.lease_until
  `);
  const admission = db.prepare(`
    SELECT e.starts_at, e.ends_at
    FROM gate_windows e JOIN ticket_tiers t ON t.event_id = e.id
    WHERE e.id = ? AND t.id = ?
  `);
  const fence = 'check_in_id = ? AND lease_token = ? AND lease_until > ?';
  const save = db.prepare(`
    UPDATE gate_redemptions SET state = 'redemption_prepared', prepared_tx_id = ?, submission_ref = ?,
      valid_until = ?, prepared_after_height = ?, observed_height = ?, observed_hash = ?, observed_at = ?, failure = NULL
    WHERE ${fence} AND prepared_tx_id IS NULL
  `);
  const begin = db.prepare(`
    UPDATE gate_redemptions SET state = 'redemption_submitting', submission_started_at = COALESCE(submission_started_at, ?),
      observed_height = ?, observed_hash = ?, observed_at = ?, last_reconciled_at = COALESCE(?, last_reconciled_at),
      failure = NULL
    WHERE ${fence} AND prepared_tx_id = ?
  `);
  const finishUpdate = db.prepare(`
    UPDATE gate_redemptions SET state = ?, failure = ?, next_attempt_at = ?, lease_token = NULL, lease_until = NULL,
      observed_height = COALESCE(?, observed_height), observed_hash = COALESCE(?, observed_hash),
      observed_at = COALESCE(?, observed_at), last_reconciled_at = COALESCE(?, last_reconciled_at),
      confirmed_tx_id = ?, confirmed_height = ?, confirmed_hash = ?, confirmations = ?
    WHERE ${fence}
  `);

  function claim(): Job | undefined {
    return transaction(db, () => {
      const time = now();
      const row = due.get(destinationGenesisHash, policyId, time, time) as Reservation | undefined;
      if (!row) return;
      const attemptId = row.attempt_id ?? randomBytes(32).toString('hex');
      const lease = randomBytes(32).toString('hex');
      take.run(row.id, attemptId, time, lease, time + leaseMs);
      return {
        row, lease,
        binding: {
          checkInId: row.id, attemptId, eventId: row.event_id, tierId: row.tier_id, ownerPaymentKeyHash: row.owner_payment_key_hash,
          ticket: { destinationGenesisHash: row.destination_genesis_hash, policyId: row.policy_id, assetNameHex: row.asset_name_hex },
          reservedOwnership: {
            blockHeight: row.ownership_block_height, blockHash: row.ownership_block_hash,
            observedAtUnixMs: row.ownership_observed_at,
          },
        },
      };
    });
  }

  function windowOpen(job: Job, time: number) {
    const event = admission.get(job.binding.eventId, job.binding.tierId) as { starts_at: string; ends_at: string } | undefined;
    return !!event && Date.parse(event.starts_at) <= time && time < Date.parse(event.ends_at);
  }

  function finish(job: Job, outcome: Outcome) {
    const { state, failure, delay, observation, reconciledAt, confirmation } = outcome;
    transaction(db, () => {
      const time = now();
      finishUpdate.run(state, failure ?? null, time + (delay ?? retryMs),
        observation?.blockHeight ?? null, observation?.blockHash ?? null, observation?.observedAtUnixMs ?? null,
        reconciledAt ?? null, confirmation?.transactionId ?? null, confirmation?.blockHeight ?? null,
        confirmation?.blockHash ?? null, confirmation?.confirmations ?? null, job.row.id, job.lease, time);
    });
  }

  function defer(job: Job, failure: GateRedemptionFailure, reconciledAt?: number) {
    finish(job, { state: job.row.prepared_tx_id ? 'redemption_uncertain' : 'pending_redemption', failure, reconciledAt });
  }

  function fresh(job: Job, point: CardanoOwnershipPoint) {
    try {
      requireFreshOwnership(point, now());
      requireOwnershipAtLeast(point, job.binding.reservedOwnership);
      const { observed_height, observed_hash, observed_at } = job.row;
      if (observed_height !== null && observed_hash !== null) {
        requireOwnershipAtLeast(point, { blockHeight: observed_height, blockHash: observed_hash });
      }
      return point.observedAtUnixMs >= (observed_at ?? job.binding.reservedOwnership.observedAtUnixMs);
    } catch {
      return false;
    }
  }

  function recordEvidence(job: Job, observation: CardanoOwnershipPoint,
    evidence: Omit<GateRedemptionConfirmation, 'confirmations'>, external: boolean, reconciledAt?: number) {
    const confirmations = observation.blockHeight - evidence.blockHeight + 1;
    const reserved = job.binding.reservedOwnership;
    if (!Number.isSafeInteger(confirmations) || confirmations < 1 ||
        ((confirmations === 1) !== (evidence.blockHash === observation.blockHash)) ||
        (evidence.blockHeight === reserved.blockHeight && evidence.blockHash !== reserved.blockHash) ||
        (evidence.blockHeight === job.row.observed_height && evidence.blockHash !== job.row.observed_hash) ||
        (!external && (evidence.transactionId !== job.row.prepared_tx_id ||
          job.row.prepared_after_height === null || evidence.blockHeight <= job.row.prepared_after_height)) ||
        (external && evidence.transactionId === job.row.prepared_tx_id)) {
      return defer(job, 'invalid_evidence', reconciledAt);
    }
    if (confirmations < minimumConfirmations) {
      return finish(job, {
        state: job.row.prepared_tx_id ? 'redemption_uncertain' : 'pending_redemption',
        failure: 'insufficient_confirmations', observation, reconciledAt, delay: pollMs,
      });
    }
    if (external) return finish(job, { state: 'redemption_conflict', failure: 'external_redemption', observation, reconciledAt });
    finish(job, { state: 'redemption_confirmed', confirmation: { ...evidence, confirmations }, observation, reconciledAt });
  }

  async function submit(job: Job, prepared: PreparedRedemption, observation: CardanoOwnershipPoint, reconciledAt?: number) {
    const result = transaction(db, () => {
      const time = now();
      if (!windowOpen(job, time)) return 'admission_closed';
      if (prepared.validUntilUnixMs <= time) return 'transaction_expired';
      if (!fresh(job, observation)) return 'stale_observation';
      // This marker commits before the adapter is called, even if the worker then crashes.
      return begin.run(time, observation.blockHeight, observation.blockHash, observation.observedAtUnixMs, reconciledAt ?? null,
        job.row.id, job.lease, time, prepared.transactionId).changes === 1 ? 'begin' : 'lease_lost';
    });
    if (result === 'lease_lost') return;
    if (result !== 'begin') {
      const uncertain = job.row.submission_started_at !== null || result === 'stale_observation';
      return finish(job, { state: uncertain ? 'redemption_uncertain' : 'redemption_failed', failure: result, observation, reconciledAt });
    }
    const reply = await underLease(job, (signal) =>
      provider.submit(structuredClone(job.binding), { ...prepared }, { ...observation }, signal))
      .catch(() => undefined);
    const parsed = redemptionSubmissionSchema.safeParse(reply);
    if (!parsed.success || !isDeepStrictEqual(parsed.data.binding, job.binding) ||
        parsed.data.transactionId !== prepared.transactionId || parsed.data.state !== 'submitted') {
      return defer(job, 'submission_unknown', reconciledAt);
    }
    finish(job, { state: 'redemption_submitted', delay: pollMs });
  }

  async function start(job: Job) {
    if (!windowOpen(job, now())) return finish(job, { state: 'redemption_failed', failure: 'admission_closed' });
    const reply = await withCardanoDeadline((signal) => provider.inspect(structuredClone(job.binding), signal)).catch(() => undefined);
    if (reply === undefined) return defer(job, 'provider_unavailable');
    const inspected = redemptionInspectionSchema.safeParse(reply);
    if (!inspected.success || !isDeepStrictEqual(inspected.data.binding, job.binding)) return defer(job, 'invalid_evidence');
    const reading = inspected.data;
    if (reading.state === 'uncertain') return defer(job, 'provider_unavailable');
    const { observation } = reading;
    if (!fresh(job, observation)) return defer(job, 'stale_observation');
    if (reading.state === 'redeemed') return recordEvidence(job, observation, reading.evidence, true);
    if (reading.state === 'ineligible' || reading.ownerPaymentKeyHash !== job.binding.ownerPaymentKeyHash) {
      return finish(job, { state: 'redemption_failed', failure: reading.state === 'ineligible' ? 'ticket_ineligible' : 'owner_changed', observation });
    }
    if (!windowOpen(job, now())) return finish(job, { state: 'redemption_failed', failure: 'admission_closed', observation });
    const preparation = await underLease(job, (signal) => provider.prepare(structuredClone(job.binding), { ...observation }, signal), preparationTimeoutMs)
      .catch(() => undefined);
    if (preparation === undefined) return defer(job, 'provider_unavailable');
    const parsed = redemptionPreparationSchema.safeParse(preparation);
    if (!parsed.success || !isDeepStrictEqual(parsed.data.binding, job.binding)) return defer(job, 'invalid_evidence');
    const prepared = parsed.data.transaction;
    const saved = transaction(db, () => save.run(prepared.transactionId, prepared.submissionRef, prepared.validUntilUnixMs,
      observation.blockHeight, observation.blockHeight, observation.blockHash, observation.observedAtUnixMs,
      job.row.id, job.lease, now()).changes === 1);
    if (!saved) return;
    job.row.prepared_tx_id = prepared.transactionId;
    await submit(job, prepared, observation);
  }

  async function reconcile(job: Job, prepared: PreparedRedemption) {
    const reply = await withCardanoDeadline((signal) => provider.reconcile(structuredClone(job.binding), { ...prepared }, signal))
      .catch(() => undefined);
    const reconciledAt = now();
    if (reply === undefined) return defer(job, 'provider_unavailable', reconciledAt);
    const parsed = redemptionReconciliationSchema.safeParse(reply);
    if (!parsed.success || !isDeepStrictEqual(parsed.data.binding, job.binding) ||
        parsed.data.transactionId !== prepared.transactionId) return defer(job, 'invalid_evidence', reconciledAt);
    const reading = parsed.data;
    const { observation } = reading;
    if (!fresh(job, observation)) return defer(job, 'stale_observation', reconciledAt);
    switch (reading.state) {
      case 'safe_to_submit':
        if (reading.ownerPaymentKeyHash !== job.binding.ownerPaymentKeyHash) {
          return finish(job, {
            state: job.row.submission_started_at === null ? 'redemption_failed' : 'redemption_uncertain',
            failure: 'owner_changed', observation, reconciledAt,
          });
        }
        return submit(job, prepared, observation, reconciledAt);
      case 'confirmed':
      case 'external_redemption':
        return recordEvidence(job, observation, reading.evidence, reading.state === 'external_redemption', reconciledAt);
      case 'terminal_failure':
        return finish(job, { state: 'redemption_failed', failure: reading.reason, observation, reconciledAt });
      case 'awaiting_confirmation':
        return finish(job, { state: 'redemption_submitted', observation, reconciledAt, delay: pollMs });
      case 'not_visible':
      case 'uncertain':
        return finish(job, { state: 'redemption_uncertain', failure: 'submission_unknown', observation, reconciledAt });
    }
  }

  return {
    enabled: true,
    async processOne() {
      const job = claim();
      if (!job) return false;
      const { prepared_tx_id, submission_ref, valid_until } = job.row;
      if (prepared_tx_id !== null && submission_ref !== null && valid_until !== null) {
        await reconcile(job, { transactionId: prepared_tx_id, submissionRef: submission_ref, validUntilUnixMs: valid_until });
      } else {
        await start(job);
      }
      return true;
    },
  };
}
