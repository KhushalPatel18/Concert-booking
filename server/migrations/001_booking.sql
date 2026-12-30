CREATE TABLE holds (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'PAID', 'EXPIRED', 'RELEASED')),
  expires_at BIGINT NOT NULL,
  total INTEGER NOT NULL CHECK (total > 0),
  created_at BIGINT NOT NULL,
  payment_reference TEXT
);

CREATE TABLE seats (
  id TEXT PRIMARY KEY,
  row_label TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number > 0),
  price INTEGER NOT NULL CHECK (price > 0),
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'HELD', 'SOLD')),
  hold_id TEXT REFERENCES holds(id),
  hold_expires_at BIGINT,
  UNIQUE (row_label, number),
  CHECK ((status = 'AVAILABLE') = (hold_id IS NULL)),
  CHECK ((status = 'HELD') = (hold_expires_at IS NOT NULL))
);

CREATE TABLE hold_seats (
  hold_id TEXT NOT NULL REFERENCES holds(id),
  seat_id TEXT NOT NULL REFERENCES seats(id),
  PRIMARY KEY (hold_id, seat_id)
);

CREATE TABLE bookings (
  id TEXT PRIMARY KEY,
  hold_id TEXT NOT NULL REFERENCES holds(id),
  user_id TEXT NOT NULL,
  seat_id TEXT NOT NULL UNIQUE REFERENCES seats(id),
  price INTEGER NOT NULL CHECK (price > 0),
  created_at BIGINT NOT NULL,
  FOREIGN KEY (hold_id, seat_id) REFERENCES hold_seats(hold_id, seat_id)
);

CREATE TABLE idempotency_keys (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json JSON NOT NULL,
  status_code INTEGER NOT NULL,
  created_at BIGINT NOT NULL DEFAULT floor(extract(epoch FROM clock_timestamp()) * 1000),
  PRIMARY KEY (user_id, key)
);

CREATE INDEX idx_seats_status ON seats(status);
CREATE INDEX idx_seats_hold_id ON seats(hold_id);
CREATE INDEX idx_holds_status_expires_at ON holds(status, expires_at);
CREATE INDEX idx_bookings_user_id ON bookings(user_id);
