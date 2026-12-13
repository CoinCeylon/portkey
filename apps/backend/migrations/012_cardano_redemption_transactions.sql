CREATE TABLE cardano_redemption_transactions (
  attempt_id TEXT PRIMARY KEY NOT NULL REFERENCES gate_redemptions(attempt_id) ON DELETE RESTRICT,
  check_in_id TEXT NOT NULL UNIQUE REFERENCES gate_redemptions(check_in_id) ON DELETE RESTRICT,
  transaction_id TEXT NOT NULL UNIQUE CHECK (length(transaction_id) = 64),
  signed_tx TEXT NOT NULL CHECK (length(signed_tx) BETWEEN 2 AND 32768 AND length(signed_tx) % 2 = 0),
  valid_until INTEGER NOT NULL CHECK (valid_until > 0),
  binding_json TEXT NOT NULL CHECK (length(binding_json) BETWEEN 2 AND 4096),
  evidence_json TEXT NOT NULL CHECK (length(evidence_json) BETWEEN 2 AND 65536)
) STRICT;
