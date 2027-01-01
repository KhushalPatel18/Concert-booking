const { isIP } = require('node:net');
const { createHash, randomInt } = require('node:crypto');
const config = require('../config');
const { pool } = require('../db');
const { formatError } = require('../errors');
const asyncRoute = require('./asyncRoute');

function clientIp(req) {
  // Only the hosted Vercel ingress sets this trusted header. A direct server
  // uses Express's socket address and its explicitly configured proxy chain.
  if (process.env.VERCEL === '1') {
    const forwarded = req.get('x-vercel-forwarded-for');
    if (isIP(forwarded)) return forwarded;
  }
  return req.ip || 'unknown';
}

// Coalesce requests for the same bucket arriving in one event-loop turn.
// PostgreSQL assigns the entire range atomically. No local quota survives a
// flush and no caller is admitted until the database returns its position.
const pending = new Map();
function increment(key, seconds) {
  let batch = pending.get(key);
  if (!batch) {
    batch = [];
    pending.set(key, batch);
    setImmediate(async () => {
      pending.delete(key);
      try {
        const { hits, wait } = await reserve(key, seconds, batch.length);
        batch.forEach(({ resolve }, i) => resolve({ hits: hits - batch.length + i + 1, wait }));
      } catch (error) {
        batch.forEach(({ reject }) => reject(error));
      }
    });
  }
  return new Promise((resolve, reject) => batch.push({ resolve, reject }));
}

async function reserve(key, seconds, count) {
  const bucket = createHash('sha256').update(key).digest();
  // The conflicting row is locked before its counter is evaluated. Expired
  // windows reset on access even if the application has been idle for days.
  const { rows: [result] } = await pool.query(`
    INSERT INTO rate_limits AS r (bucket, hits, reset_at)
    VALUES ($1, $3, statement_timestamp() + $2 * interval '1 second')
    ON CONFLICT (bucket) DO UPDATE SET
      hits = CASE WHEN r.reset_at <= statement_timestamp() THEN EXCLUDED.hits ELSE r.hits + EXCLUDED.hits END,
      reset_at = CASE WHEN r.reset_at <= statement_timestamp() THEN EXCLUDED.reset_at ELSE r.reset_at END
    RETURNING hits, GREATEST(1, ceil(extract(epoch FROM reset_at - statement_timestamp())))::int AS wait
  `, [bucket, seconds, count]);
  return result;
}

async function consume(res, key, limit, seconds) {
  const result = await increment(key, seconds);
  if (result.hits <= limit) return true;
  res.set('Retry-After', String(result.wait));
  res.status(429).json(formatError('RATE_LIMITED', `Too many requests. Retry after ${result.wait}s.`));
  return false;
}

// Amortize bounded housekeeping over requests. No timers or fire-and-forget
// work. Expiry checks never depend on whether a cleanup batch was run.
async function pruneExpired() {
  await pool.query(`
    WITH old_buckets AS (
      DELETE FROM rate_limits WHERE bucket IN (
        SELECT bucket FROM rate_limits WHERE reset_at <= statement_timestamp()
        ORDER BY reset_at LIMIT 128 FOR UPDATE SKIP LOCKED
      )
    )
    DELETE FROM sessions WHERE token_hash IN (
      SELECT token_hash FROM sessions WHERE expires_at <= statement_timestamp()
      ORDER BY expires_at LIMIT 64 FOR UPDATE SKIP LOCKED
    )
  `);
}

function limitRequests(scope, identity) {
  return asyncRoute(async (req, res, next) => {
    const id = identity(req);
    if (!id) return next();
    const write = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
    const limit = write ? config.RATE_LIMIT_WRITE_MAX : config.RATE_LIMIT_READ_MAX;
    const key = `${scope}:${write ? 'w' : 'r'}:${id}`;
    if (!await consume(res, key, limit, Math.max(1, config.RATE_LIMIT_WINDOW_SECONDS))) return;
    if (scope === 'ip' && randomInt(32) === 0) await pruneExpired();
    next();
  });
}

module.exports = {
  limitIp: limitRequests('ip', clientIp),
  limitUser: limitRequests('account', (req) => req.userId),
  limitAuth: asyncRoute(async (req, res, next) => {
    if (await consume(res, 'auth:' + clientIp(req), config.AUTH_RATE_LIMIT_MAX, 60)) next();
  }),
};
