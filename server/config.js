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

// Match Neon CLI's file choice, including when npm runs from server/.
// A shell override must never pair a local app URL with a file's production migration URL.
const shellDatabaseUrl = process.env.DATABASE_URL;
const shellDirectUrl = process.env.DATABASE_URL_UNPOOLED;
const SERVERLESS = process.env.VERCEL === '1' || process.env.ENCORE_SERVERLESS === '1';
if (!SERVERLESS || process.env.NODE_ENV === 'test') {
  const envPath = ['.env', '.env.local']
    .map((file) => path.resolve(__dirname, '..', file))
    .find((file) => fs.existsSync(file));
  if (envPath) process.loadEnvFile(envPath);
}

const migrationUrl = shellDatabaseUrl
  ? shellDirectUrl || shellDatabaseUrl
  : process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;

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
  SERVERLESS,
  PRODUCTION: process.env.NODE_ENV === 'production' || (SERVERLESS && process.env.NODE_ENV !== 'test'),
  POOL_MAX: Math.min(10, Math.max(1, intEnv('PG_POOL_MAX', SERVERLESS ? 4 : 10))),
  TRUST_PROXY_HOPS: Math.max(0, intEnv('TRUST_PROXY_HOPS', 0)),
  SESSION_TTL_SECONDS: Math.max(1, intEnv('SESSION_TTL_SECONDS', 604800)),
  AUTH_RATE_LIMIT_MAX: Math.max(1, intEnv('AUTH_RATE_LIMIT_MAX', 12)),
  databaseConfig,
  migrationUrl,
  HOLD_TTL_SECONDS: intEnv('HOLD_TTL_SECONDS', 300),
  MAX_SEATS_PER_HOLD: intEnv('MAX_SEATS_PER_HOLD', 6),
  SEAT_ROWS: intEnv('SEAT_ROWS', 10),
  SEATS_PER_ROW: intEnv('SEATS_PER_ROW', 50),
  SWEEP_INTERVAL_SECONDS: intEnv('SWEEP_INTERVAL_SECONDS', 5),
  RATE_LIMIT_WINDOW_SECONDS: intEnv('RATE_LIMIT_WINDOW_SECONDS', 10),
  RATE_LIMIT_READ_MAX: intEnv('RATE_LIMIT_READ_MAX', 120),
  RATE_LIMIT_WRITE_MAX: intEnv('RATE_LIMIT_WRITE_MAX', 20),
};
