CREATE TABLE event_cardano_registries (
  event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE RESTRICT,
  policy_id TEXT NOT NULL CHECK (length(policy_id) = 56),
  script_address TEXT NOT NULL,
  organizer_pkh TEXT NOT NULL CHECK (length(organizer_pkh) = 56),
  tx_hash TEXT NOT NULL CHECK (length(tx_hash) = 64),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE cardano_gate_redemptions (
  asset_id TEXT PRIMARY KEY CHECK (length(asset_id) = 56),
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  tier_id TEXT,
  gate TEXT,
  holder_pkh TEXT NOT NULL CHECK (length(holder_pkh) = 56),
  checked_in_at INTEGER NOT NULL,
  redeem_state TEXT NOT NULL CHECK (redeem_state IN ('queued', 'submitted', 'confirmed', 'failed')),
  redeem_tx_hash TEXT,
  redeem_error TEXT
) STRICT;

CREATE INDEX cardano_gate_redemptions_event_idx ON cardano_gate_redemptions (event_id, checked_in_at DESC);
