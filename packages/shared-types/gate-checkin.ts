export type GateRedemptionState =
  | 'pending_redemption'
  | 'redemption_prepared'
  | 'redemption_submitting'
  | 'redemption_submitted'
  | 'redemption_uncertain'
  | 'redemption_confirmed'
  | 'redemption_failed'
  | 'redemption_conflict';

export type GateRedemptionFailure =
  | 'provider_unavailable' | 'invalid_evidence' | 'stale_observation' | 'insufficient_confirmations'
  | 'admission_closed' | 'owner_changed' | 'ticket_ineligible' | 'external_redemption'
  | 'submission_unknown' | 'transaction_expired' | 'transaction_rejected';

export interface GateRedemptionConfirmation {
  transactionId: string;
  blockHeight: number;
  blockHash: string;
  confirmations: number;
}

/** Durable local reservation and its Cardano redemption lifecycle. */
export interface GateCheckInInfo {
  state: GateRedemptionState;
  checkInId: string;
  eventId: string;
  tierId: string;
  gate: string | null;
  createdAtUnixMs: number;
  transactionId?: string;
  submissionStartedAtUnixMs?: number;
  confirmation?: GateRedemptionConfirmation;
  failure?: GateRedemptionFailure;
}

export interface GateCheckInConflict {
  state: 'reservation_exists';
  /** Available within the scanner's authorized event and gate. */
  reservation?: GateCheckInInfo;
}
