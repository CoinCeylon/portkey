CREATE TABLE purchase_relay_events (
  event_id TEXT PRIMARY KEY,
  source_genesis_hash TEXT NOT NULL CHECK (length(source_genesis_hash) = 64),
  source_contract_address TEXT NOT NULL CHECK (length(source_contract_address) = 64),
  destination_genesis_hash TEXT NOT NULL CHECK (length(destination_genesis_hash) = 64),
  destination_policy_id TEXT NOT NULL CHECK (length(destination_policy_id) = 56),
  verification_key TEXT NOT NULL CHECK (length(verification_key) = 64),
  UNIQUE (event_id, source_genesis_hash, source_contract_address)
) STRICT;

CREATE TABLE purchase_relay_authorizations (
  source_genesis_hash TEXT NOT NULL,
  source_contract_address TEXT NOT NULL,
  permit_id TEXT NOT NULL CHECK (length(permit_id) = 64),
  event_id TEXT NOT NULL,
  tier_id TEXT NOT NULL CHECK (length(tier_id) = 36),
  buyer_payment_key_hash TEXT NOT NULL CHECK (length(buyer_payment_key_hash) = 56),
  expires_at_unix_ms INTEGER NOT NULL CHECK (expires_at_unix_ms > 0),
  signature TEXT NOT NULL CHECK (length(signature) = 128),
  finalized_block_height INTEGER NOT NULL CHECK (finalized_block_height >= 0),
  finalized_block_hash TEXT NOT NULL CHECK (length(finalized_block_hash) = 64),
  PRIMARY KEY (source_genesis_hash, source_contract_address, permit_id),
  FOREIGN KEY (event_id, source_genesis_hash, source_contract_address)
    REFERENCES purchase_relay_events(event_id, source_genesis_hash, source_contract_address)
) STRICT;
