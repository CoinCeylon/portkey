import { z } from 'zod';
import { uuid } from './events.ts';
import { genesisHashSchema, pointSchema, policyIdSchema, ticketSchema, type CardanoOwnershipPoint } from './ticket-ownership.ts';

const binding = z.strictObject({
  checkInId: genesisHashSchema,
  attemptId: genesisHashSchema,
  ticket: ticketSchema,
  eventId: uuid,
  tierId: uuid,
  ownerPaymentKeyHash: policyIdSchema,
  reservedOwnership: pointSchema,
});
const evidence = z.strictObject({
  transactionId: genesisHashSchema,
  blockHeight: z.int().nonnegative(),
  blockHash: genesisHashSchema,
});
const prepared = z.strictObject({
  transactionId: genesisHashSchema,
  submissionRef: z.string().regex(/^[A-Za-z0-9:_-]{1,192}$/),
  validUntilUnixMs: z.int().positive(),
});

const ticketReading = { binding, observation: pointSchema };
const transactionReading = { ...ticketReading, transactionId: genesisHashSchema };
export const redemptionInspectionSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('available'), ...ticketReading, ownerPaymentKeyHash: policyIdSchema }),
  z.strictObject({ state: z.literal('ineligible'), ...ticketReading, reason: z.enum(['ineligible', 'cancelled', 'resale_locked']) }),
  z.strictObject({ state: z.literal('redeemed'), ...ticketReading, evidence }),
  z.strictObject({ state: z.literal('uncertain'), binding }),
]);
export const redemptionPreparationSchema = z.strictObject({ binding, transaction: prepared });
export const redemptionSubmissionSchema = z.strictObject({
  state: z.enum(['submitted', 'uncertain']), binding, transactionId: genesisHashSchema,
});
export const redemptionReconciliationSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('safe_to_submit'), ...transactionReading, ownerPaymentKeyHash: policyIdSchema }),
  z.strictObject({ state: z.enum(['awaiting_confirmation', 'not_visible', 'uncertain']), ...transactionReading }),
  z.strictObject({ state: z.enum(['confirmed', 'external_redemption']), ...transactionReading, evidence }),
  z.strictObject({
    state: z.literal('terminal_failure'), ...transactionReading,
    reason: z.enum(['transaction_expired', 'transaction_rejected']),
  }),
]);

export type RedemptionBinding = z.infer<typeof binding>;
export type PreparedRedemption = z.infer<typeof prepared>;
export type RedemptionInspection = z.infer<typeof redemptionInspectionSchema>;
export type RedemptionPreparation = z.infer<typeof redemptionPreparationSchema>;
export type RedemptionSubmission = z.infer<typeof redemptionSubmissionSchema>;
export type RedemptionReconciliation = z.infer<typeof redemptionReconciliationSchema>;

/** Trusted adapter for the configured Cardano network. Honor cancellation on every operation. */
export interface TicketRedemptionProvider {
  /** Attest canonical state and validate the exact admission token, ownership and eligibility. */
  inspect(binding: RedemptionBinding, signal: AbortSignal): Promise<RedemptionInspection>;

  /** Prepare only. Persist the immutable transaction under an opaque, recoverable reference, idempotently by attemptId. */
  prepare(binding: RedemptionBinding, observation: CardanoOwnershipPoint, signal: AbortSignal): Promise<RedemptionPreparation>;

  /** Broadcast only the exact stored transaction while Cardano authorization, ownership and validity still hold. */
  submit(binding: RedemptionBinding, transaction: PreparedRedemption, observation: CardanoOwnershipPoint,
    signal: AbortSignal): Promise<RedemptionSubmission>;

  /**
   * Attest the expected transaction, its actual ticket transition and inclusion in the reported canonical tip.
   * Use safe_to_submit only when this exact transaction is currently authorized and safe to broadcast.
   * Use terminal_failure only when the outcome is authoritative, including whether the transaction could still redeem.
   */
  reconcile(binding: RedemptionBinding, transaction: PreparedRedemption, signal: AbortSignal): Promise<RedemptionReconciliation>;
}
