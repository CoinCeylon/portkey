CREATE TABLE event_midnight_registrations (
  event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE RESTRICT,
  source_network TEXT NOT NULL,
  source_genesis_hash TEXT NOT NULL CHECK (length(source_genesis_hash) = 64),
  source_contract_address TEXT NOT NULL CHECK (length(source_contract_address) = 64),
  state TEXT NOT NULL CHECK (state IN ('pending', 'unavailable', 'conflict', 'registered')),
  finalized_block_height INTEGER,
  finalized_block_hash TEXT,
  CHECK ((state = 'registered') = (finalized_block_height IS NOT NULL AND finalized_block_hash IS NOT NULL))
) STRICT;

CREATE TABLE event_midnight_registration_steps (
  event_id TEXT NOT NULL REFERENCES event_midnight_registrations(event_id) ON DELETE RESTRICT,
  step_id TEXT NOT NULL,
  student_only INTEGER CHECK (student_only IN (0, 1)),
  tx_id TEXT,
  attempt_id TEXT,
  retry_after INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, step_id),
  CHECK ((step_id = 'event') = (student_only IS NULL))
) STRICT;
