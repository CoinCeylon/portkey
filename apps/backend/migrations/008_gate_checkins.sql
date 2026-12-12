-- Audit references are retained independently of the events, accounts and gate sessions they identify.
CREATE TABLE gate_checkins (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 64 AND id NOT GLOB '*[^0-9a-f]*'),
  destination_genesis_hash TEXT NOT NULL CHECK (
    length(destination_genesis_hash) = 64 AND length(CAST(destination_genesis_hash AS BLOB)) = 64
    AND destination_genesis_hash NOT GLOB '*[^0-9a-f]*'
  ),
  policy_id TEXT NOT NULL CHECK (
    length(policy_id) = 56 AND length(CAST(policy_id AS BLOB)) = 56 AND policy_id NOT GLOB '*[^0-9a-f]*'
  ),
  asset_name_hex TEXT NOT NULL CHECK (
    length(asset_name_hex) <= 64 AND length(asset_name_hex) % 2 = 0
    AND length(CAST(asset_name_hex AS BLOB)) = length(asset_name_hex) AND asset_name_hex NOT GLOB '*[^0-9a-f]*'
  ),
  event_id TEXT NOT NULL,
  tier_id TEXT NOT NULL,
  gate TEXT,
  scanner_user_id TEXT NOT NULL,
  gate_session_id TEXT NOT NULL,
  owner_payment_key_hash TEXT NOT NULL CHECK (length(owner_payment_key_hash) = 56),
  ownership_block_height INTEGER NOT NULL CHECK (ownership_block_height >= 0),
  ownership_block_hash TEXT NOT NULL CHECK (length(ownership_block_hash) = 64),
  ownership_observed_at INTEGER NOT NULL CHECK (ownership_observed_at >= 0),
  created_at INTEGER NOT NULL CHECK (created_at >= ownership_observed_at),
  state TEXT NOT NULL DEFAULT 'pending_redemption' CHECK (state = 'pending_redemption'),
  UNIQUE (destination_genesis_hash, policy_id, asset_name_hex)
) STRICT;

CREATE INDEX gate_checkins_event_gate_time ON gate_checkins(event_id, gate, created_at);
