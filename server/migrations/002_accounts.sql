CREATE TABLE users (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  full_name TEXT NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 100),
  email TEXT UNIQUE CHECK (email = lower(btrim(email))),
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin')),
  archived BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (archived AND email IS NULL AND password_hash IS NULL AND role = 'customer')
    OR (NOT archived AND email IS NOT NULL AND password_hash IS NOT NULL)
  )
);

-- Preserve every pre-account ID and its history. These records have no
-- credentials, cannot sign in, and can never be claimed through signup.
INSERT INTO users (id, full_name, archived)
SELECT user_id, 'Archived owner', true
FROM (
  SELECT user_id FROM holds
  UNION SELECT user_id FROM bookings
  UNION SELECT user_id FROM idempotency_keys
) AS historical;

ALTER TABLE holds ADD FOREIGN KEY (user_id) REFERENCES users(id);
ALTER TABLE bookings ADD FOREIGN KEY (user_id) REFERENCES users(id);
ALTER TABLE idempotency_keys ADD FOREIGN KEY (user_id) REFERENCES users(id);
CREATE INDEX idx_active_holds_by_owner ON holds(user_id, expires_at) WHERE status = 'ACTIVE';

CREATE TABLE sessions (
  token_hash BYTEA PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL CHECK (expires_at > created_at)
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expiry ON sessions(expires_at);
