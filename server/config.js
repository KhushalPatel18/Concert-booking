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

// npm workspace scripts can run from server/ or the repository root.
const envPath = path.resolve(__dirname, '..', '.env');
if (fs.existsSync(envPath)) process.loadEnvFile(envPath);

function databaseConfig(connectionString) {
  if (!connectionString || !URL.canParse(connectionString)) {
    throw new Error('Set DATABASE_URL to a PostgreSQL URL (see .env.example)');
  }
  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname.length < 2) {
    throw new Error('A PostgreSQL URL with a host and database name is required');
  }

  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const mode = url.searchParams.get('sslmode') || (local ? 'disable' : 'verify-full');
  if (!['require', 'verify-ca', 'verify-full'].includes(mode) && !(local && mode === 'disable')) {
    throw new Error('Use verified TLS for remote PostgreSQL connections');
  }
  // pg parses connection-string SSL parameters after the ssl object, overriding it.
  // Pass discrete fields so the URL cannot silently weaken verification.
  const ssl = mode === 'disable' ? false : { rejectUnauthorized: true };
  if (ssl && process.env.DATABASE_SSL_CA) {
    ssl.ca = fs.readFileSync(process.env.DATABASE_SSL_CA, 'utf8');
  }
  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port || 5432),
    database: decodeURIComponent(url.pathname.slice(1)),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ssl,
    enableChannelBinding: true,
    connectionTimeoutMillis: 10000,
  };
}

module.exports = {
  PORT: intEnv('PORT', 3000),
  databaseConfig,
  HOLD_TTL_SECONDS: intEnv('HOLD_TTL_SECONDS', 300),
  MAX_SEATS_PER_HOLD: intEnv('MAX_SEATS_PER_HOLD', 6),
  SEAT_ROWS: intEnv('SEAT_ROWS', 10),
  SEATS_PER_ROW: intEnv('SEATS_PER_ROW', 50),
  SWEEP_INTERVAL_SECONDS: intEnv('SWEEP_INTERVAL_SECONDS', 5),
  RATE_LIMIT_WINDOW_SECONDS: intEnv('RATE_LIMIT_WINDOW_SECONDS', 10),
  RATE_LIMIT_READ_MAX: intEnv('RATE_LIMIT_READ_MAX', 120),
  RATE_LIMIT_WRITE_MAX: intEnv('RATE_LIMIT_WRITE_MAX', 20),
};
