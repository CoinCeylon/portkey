CREATE TABLE gate_redemptions (
  check_in_id TEXT PRIMARY KEY NOT NULL REFERENCES gate_checkins(id) ON DELETE RESTRICT,
  attempt_id TEXT NOT NULL UNIQUE CHECK (length(attempt_id) = 64),
  state TEXT NOT NULL CHECK (state IN (
    'pending_redemption', 'redemption_prepared', 'redemption_submitting', 'redemption_submitted',
    'redemption_uncertain', 'redemption_confirmed', 'redemption_failed', 'redemption_conflict'
  )),
  prepared_tx_id TEXT UNIQUE CHECK (length(prepared_tx_id) = 64),
  submission_ref TEXT CHECK (length(submission_ref) BETWEEN 1 AND 192),
  valid_until INTEGER,
  prepared_after_height INTEGER,
  submission_started_at INTEGER,
  last_reconciled_at INTEGER,
  observed_height INTEGER,
  observed_hash TEXT,
  observed_at INTEGER,
  confirmed_tx_id TEXT,
  confirmed_height INTEGER,
  confirmed_hash TEXT,
  confirmations INTEGER,
  failure TEXT CHECK (failure IN (
    'provider_unavailable', 'invalid_evidence', 'stale_observation', 'insufficient_confirmations',
    'admission_closed', 'owner_changed', 'ticket_ineligible', 'external_redemption',
    'submission_unknown', 'transaction_expired', 'transaction_rejected'
  )),
  next_attempt_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK ((prepared_tx_id IS NULL) = (submission_ref IS NULL)
     AND (prepared_tx_id IS NULL) = (valid_until IS NULL)
     AND (prepared_tx_id IS NULL) = (prepared_after_height IS NULL)),
  CHECK (prepared_tx_id IS NOT NULL OR (
    state IN ('pending_redemption', 'redemption_failed', 'redemption_conflict') AND submission_started_at IS NULL
  )),
  CHECK ((observed_height IS NULL) = (observed_hash IS NULL) AND (observed_height IS NULL) = (observed_at IS NULL)),
  CHECK ((state = 'redemption_confirmed') = (confirmed_tx_id IS NOT NULL)
     AND (confirmed_tx_id IS NULL) = (confirmed_height IS NULL)
     AND (confirmed_tx_id IS NULL) = (confirmed_hash IS NULL)
     AND (confirmed_tx_id IS NULL) = (confirmations IS NULL)
     AND (confirmed_tx_id IS NULL OR (confirmed_tx_id = prepared_tx_id AND confirmations > 0)))
) STRICT;

CREATE INDEX gate_redemptions_due ON gate_redemptions(next_attempt_at, check_in_id)
  WHERE state IN ('pending_redemption', 'redemption_prepared', 'redemption_submitting', 'redemption_submitted', 'redemption_uncertain');
