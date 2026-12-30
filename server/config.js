const fs = require('fs');
const path = require('path');

function intEnv(name, defaultValue) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    return defaultValue;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) ? defaultValue : parsed;
}

// Resolve the default DB path from the repository root so server/ and scripts/ always target the same file.
const DEFAULT_DB_PATH = path.resolve(__dirname, '..', 'data', 'seats.db');
const DB_PATH = process.env.DB_PATH || DEFAULT_DB_PATH;

// Ensure the database directory exists on startup (skip for SQLite in-memory databases).
if (DB_PATH !== ':memory:') {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
}

module.exports = {
  PORT: intEnv('PORT', 3000),
  DB_PATH,
  HOLD_TTL_SECONDS: intEnv('HOLD_TTL_SECONDS', 300),
  MAX_SEATS_PER_HOLD: intEnv('MAX_SEATS_PER_HOLD', 6),
  SEAT_ROWS: intEnv('SEAT_ROWS', 10),
  SEATS_PER_ROW: intEnv('SEATS_PER_ROW', 50),
  SWEEP_INTERVAL_SECONDS: intEnv('SWEEP_INTERVAL_SECONDS', 5),
  RATE_LIMIT_WINDOW_SECONDS: intEnv('RATE_LIMIT_WINDOW_SECONDS', 10),
  RATE_LIMIT_READ_MAX: intEnv('RATE_LIMIT_READ_MAX', 120),
  RATE_LIMIT_WRITE_MAX: intEnv('RATE_LIMIT_WRITE_MAX', 20),
};
