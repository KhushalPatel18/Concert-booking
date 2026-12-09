const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

if (config.DB_PATH !== ':memory:') {
  fs.mkdirSync(path.dirname(config.DB_PATH), { recursive: true });
}

const db = new Database(config.DB_PATH);

// Configure WAL mode, foreign keys, and busy wait timeout for concurrent access.
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
  CREATE TABLE IF NOT EXISTS seats (
    id TEXT PRIMARY KEY,
    row_label TEXT NOT NULL,
    number INTEGER NOT NULL,
    price INTEGER NOT NULL CHECK(price > 0),
    status TEXT NOT NULL DEFAULT 'AVAILABLE'
           CHECK(status IN ('AVAILABLE','HELD','SOLD')),
    hold_id TEXT NULL,
    hold_expires_at INTEGER NULL
  );

  CREATE TABLE IF NOT EXISTS holds (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('ACTIVE','PAID','EXPIRED','RELEASED')),
    expires_at INTEGER NOT NULL,
    total INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS hold_seats (
    hold_id TEXT NOT NULL REFERENCES holds(id),
    seat_id TEXT NOT NULL REFERENCES seats(id),
    PRIMARY KEY (hold_id, seat_id)
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id TEXT PRIMARY KEY,
    hold_id TEXT NOT NULL REFERENCES holds(id),
    user_id TEXT NOT NULL,
    seat_id TEXT NOT NULL UNIQUE REFERENCES seats(id),
    price INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS idempotency_keys (
    user_id TEXT NOT NULL,
    key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    response_json TEXT NOT NULL,
    status_code INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  );

  CREATE INDEX IF NOT EXISTS idx_seats_status ON seats(status);
  CREATE INDEX IF NOT EXISTS idx_seats_hold_id ON seats(hold_id);
  CREATE INDEX IF NOT EXISTS idx_holds_status_expires_at ON holds(status, expires_at);
  CREATE INDEX IF NOT EXISTS idx_bookings_user_id ON bookings(user_id);
`);

module.exports = db;
