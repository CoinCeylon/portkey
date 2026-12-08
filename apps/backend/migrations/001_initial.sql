CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE organiser_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE otp_challenges (
  email_key TEXT PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  digest TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts_left INTEGER NOT NULL CHECK (attempts_left BETWEEN 0 AND 5),
  delivered_at INTEGER,
  consumed_at INTEGER
) STRICT;

CREATE TABLE rate_limits (
  bucket TEXT NOT NULL,
  subject TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL CHECK (count > 0),
  PRIMARY KEY (bucket, subject, window_start)
) STRICT;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES organiser_profiles(user_id),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  venue TEXT NOT NULL,
  city TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('Campus', 'Concerts')),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL CHECK (ends_at > starts_at),
  time_zone TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('draft', 'listed')),
  chain_status TEXT NOT NULL DEFAULT 'unregistered' CHECK (chain_status = 'unregistered'),
  resale_cap_bps INTEGER NOT NULL CHECK (resale_cap_bps BETWEEN 10000 AND 15000),
  royalty_bps INTEGER NOT NULL CHECK (royalty_bps BETWEEN 0 AND 2000),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE ticket_tiers (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  name TEXT NOT NULL,
  price_lovelace INTEGER NOT NULL CHECK (price_lovelace BETWEEN 0 AND 9007199254740991),
  supply INTEGER NOT NULL CHECK (supply BETWEEN 1 AND 1000000),
  student_only INTEGER NOT NULL CHECK (student_only IN (0, 1)),
  UNIQUE (event_id, position)
) STRICT;

CREATE TABLE event_staff (
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('registration', 'scanner')),
  gate TEXT,
  assigned_at INTEGER NOT NULL,
  PRIMARY KEY (event_id, user_id, role)
) STRICT;

CREATE TABLE invitations (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  recipient_email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('registration', 'scanner')),
  gate TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  delivered_at INTEGER,
  accepted_at INTEGER,
  accepted_by TEXT REFERENCES users(id),
  revoked_at INTEGER
) STRICT;
