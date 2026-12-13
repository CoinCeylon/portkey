CREATE TABLE event_cardano_registry_attempts (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  attempt_id TEXT NOT NULL UNIQUE CHECK (length(attempt_id) = 64),
  policy_id TEXT NOT NULL CHECK (length(policy_id) = 56),
  script_address TEXT NOT NULL,
  organizer_pkh TEXT NOT NULL CHECK (length(organizer_pkh) = 56),
  registry_json TEXT NOT NULL CHECK (length(registry_json) BETWEEN 2 AND 16384),
  state TEXT NOT NULL CHECK (state IN ('preparing', 'prepared', 'submitting', 'submitted', 'uncertain', 'confirmed', 'conflict')),
  tx_hash TEXT UNIQUE CHECK (length(tx_hash) = 64),
  signed_tx TEXT CHECK (length(signed_tx) BETWEEN 2 AND 32768),
  lease_token TEXT,
  lease_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK ((tx_hash IS NULL) = (signed_tx IS NULL)),
  CHECK (tx_hash IS NOT NULL OR state IN ('preparing', 'confirmed', 'conflict'))
) STRICT;
