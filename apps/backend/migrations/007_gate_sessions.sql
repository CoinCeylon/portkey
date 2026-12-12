CREATE TABLE gate_sessions (
  id TEXT PRIMARY KEY CHECK (length(id) = 64),
  destination_genesis_hash TEXT NOT NULL CHECK (length(destination_genesis_hash) = 64),
  policy_id TEXT NOT NULL CHECK (length(policy_id) = 56),
  asset_name_hex TEXT NOT NULL CHECK (length(asset_name_hex) <= 64 AND length(asset_name_hex) % 2 = 0),
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  tier_id TEXT NOT NULL REFERENCES ticket_tiers(id) ON DELETE CASCADE,
  owner_payment_key_hash TEXT NOT NULL CHECK (length(owner_payment_key_hash) = 56),
  temporary_public_key TEXT NOT NULL CHECK (length(temporary_public_key) = 64),
  session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at AND expires_at - created_at <= 900000),
  revoked_at INTEGER,
  ownership_block_height INTEGER NOT NULL CHECK (ownership_block_height >= 0),
  ownership_block_hash TEXT NOT NULL CHECK (length(ownership_block_hash) = 64),
  ownership_observed_at INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX gate_sessions_ticket_open
  ON gate_sessions(destination_genesis_hash, policy_id, asset_name_hex) WHERE revoked_at IS NULL;
CREATE INDEX gate_sessions_expiry ON gate_sessions(expires_at);
CREATE INDEX gate_sessions_session ON gate_sessions(session_hash);
CREATE INDEX gate_sessions_event ON gate_sessions(event_id);
CREATE INDEX gate_sessions_tier ON gate_sessions(tier_id);

CREATE TRIGGER gate_sessions_revoke_on_schedule_change
AFTER UPDATE OF starts_at, ends_at ON events
WHEN OLD.starts_at <> NEW.starts_at OR OLD.ends_at <> NEW.ends_at
BEGIN
  UPDATE gate_sessions SET revoked_at = NEW.updated_at
  WHERE event_id = NEW.id AND revoked_at IS NULL AND expires_at > NEW.updated_at;
END;
