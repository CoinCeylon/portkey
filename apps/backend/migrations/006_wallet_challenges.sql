CREATE TABLE wallet_challenges (
  id TEXT PRIMARY KEY CHECK (length(id) = 64),
  session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  purpose TEXT NOT NULL,
  address_hex TEXT NOT NULL,
  payment_key_hash TEXT NOT NULL CHECK (length(payment_key_hash) = 56),
  payload BLOB NOT NULL CHECK (length(payload) BETWEEN 29 AND 4096),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  consumed_at INTEGER,
  attempts_left INTEGER NOT NULL CHECK (attempts_left BETWEEN 0 AND 5)
) STRICT;

CREATE INDEX wallet_challenges_expiry ON wallet_challenges(expires_at);
CREATE INDEX wallet_challenges_session ON wallet_challenges(session_hash);
