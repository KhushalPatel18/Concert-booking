-- Fixed windows shared across all application instances. No raw IPs or account IDs.
CREATE TABLE rate_limits (
  bucket BYTEA PRIMARY KEY,
  hits INTEGER NOT NULL CHECK (hits > 0),
  reset_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX rate_limits_reset_at ON rate_limits(reset_at);
