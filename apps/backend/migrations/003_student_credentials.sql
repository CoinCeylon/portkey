CREATE TABLE student_verification_challenges (
  account_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE,
  email_digest TEXT NOT NULL CHECK (length(email_digest) = 64),
  commitment TEXT NOT NULL CHECK (length(commitment) = 64),
  otp_digest TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts_left INTEGER NOT NULL CHECK (attempts_left BETWEEN 0 AND 5),
  delivered_at INTEGER,
  consumed_at INTEGER
) STRICT;

CREATE TABLE student_credential_configuration (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  deployment TEXT NOT NULL,
  key_check TEXT NOT NULL
) STRICT;

CREATE TABLE student_credentials (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  email_digest TEXT NOT NULL UNIQUE CHECK (length(email_digest) = 64),
  commitment TEXT NOT NULL UNIQUE CHECK (length(commitment) = 64),
  verified_at INTEGER NOT NULL
) STRICT;

CREATE TABLE student_credential_issuances (
  credential_id TEXT PRIMARY KEY REFERENCES student_credentials(id),
  state TEXT NOT NULL CHECK (state IN (
    'pending_registration', 'submitted', 'confirmed', 'retryable_failure', 'terminal_failure'
  )),
  tx_id TEXT,
  submitted_at INTEGER,
  confirmed_block_hash TEXT,
  confirmed_block_height INTEGER,
  failure TEXT CHECK (failure IN ('submission_unavailable', 'confirmation_timeout', 'chain_unavailable', 'tree_full')),
  next_attempt_at INTEGER NOT NULL,
  resubmit_after INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until INTEGER,
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK ((submitted_at IS NULL) = (tx_id IS NULL)),
  CHECK (state <> 'submitted' OR tx_id IS NOT NULL),
  CHECK ((state = 'confirmed') = (confirmed_block_hash IS NOT NULL AND confirmed_block_height IS NOT NULL))
) STRICT;

CREATE INDEX student_issuance_due_idx ON student_credential_issuances (next_attempt_at, credential_id)
WHERE state IN ('pending_registration', 'submitted', 'retryable_failure');
