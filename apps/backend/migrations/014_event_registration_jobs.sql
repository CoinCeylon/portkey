-- Only a verified organizer request can enqueue work. Never promote legacy registrations automatically.
CREATE TABLE event_registration_jobs (
  event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE RESTRICT,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  address_hex TEXT NOT NULL CHECK (length(address_hex) IN (58, 114)),
  organizer_pkh TEXT NOT NULL CHECK (length(organizer_pkh) = 56),
  settings_hash TEXT NOT NULL CHECK (length(settings_hash) = 64),
  needs_midnight INTEGER NOT NULL CHECK (needs_midnight IN (0, 1)),
  phase TEXT NOT NULL CHECK (phase IN ('requested','midnight_event','midnight_tiers','midnight_finality',
    'cardano_registry','cardano_finality','confirmed','conflict')),
  issue TEXT,
  next_attempt_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((lease_token IS NULL) = (lease_until IS NULL))
) STRICT;
CREATE INDEX event_registration_due ON event_registration_jobs(next_attempt_at)
  WHERE phase NOT IN ('confirmed','conflict');
