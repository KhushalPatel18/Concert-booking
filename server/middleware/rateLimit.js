const config = require('../config');
const { formatError } = require('../errors');

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const buckets = new Map();

const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of buckets.entries()) {
    if (entry.resetAt <= now) {
      buckets.delete(key);
    }
  }
}, 30_000);
cleanupTimer.unref();

/**
 * Fixed-window in-memory rate limiter keyed by bucket (read/write), X-User-Id, and IP.
 * Health checks are exempted so platform liveness probes are never throttled.
 */
function rateLimitMiddleware(req, res, next) {
  if (req.path === '/health') {
    return next();
  }

  const windowMs = Math.max(1000, config.RATE_LIMIT_WINDOW_SECONDS * 1000);
  const isWrite = MUTATING_METHODS.has(req.method);
  const max = isWrite ? config.RATE_LIMIT_WRITE_MAX : config.RATE_LIMIT_READ_MAX;
  const userId = req.get('X-User-Id') || 'anon';
  const ip = req.ip || 'unknown';
  const bucketKey = `${isWrite ? 'w' : 'r'}:${userId}:${ip}`;

  const now = Date.now();
  let entry = buckets.get(bucketKey);

  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
    buckets.set(bucketKey, entry);
  }

  entry.count += 1;

  if (entry.count > max) {
    const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    res.set('Retry-After', String(retryAfter));
    return res.status(429).json(
      formatError(
        'RATE_LIMITED',
        `Too many ${isWrite ? 'mutating' : 'read'} requests. Retry after ${retryAfter}s.`
      )
    );
  }

  return next();
}

module.exports = { rateLimitMiddleware };
