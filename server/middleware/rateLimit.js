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

function consume(res, key, limit, windowMs) {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }
  if (++bucket.count <= limit) return true;
  const after = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
  res.set('Retry-After', String(after));
  res.status(429).json(formatError('RATE_LIMITED', `Too many requests. Retry after ${after}s.`));
  return false;
}

// Apply the IP cap before resolving sessions, and an independent account cap afterwards.
function limitRequests(scope, identity) {
  return (req, res, next) => {
    const id = identity(req);
    if (req.path === '/health' || !id) return next();
    const write = MUTATING_METHODS.has(req.method);
    const key = `${scope}:${write ? 'w' : 'r'}:${id}`;
    const limit = write ? config.RATE_LIMIT_WRITE_MAX : config.RATE_LIMIT_READ_MAX;
    if (consume(res, key, limit, Math.max(1, config.RATE_LIMIT_WINDOW_SECONDS) * 1000)) next();
  };
}

function limitAuth(req, res, next) {
  if (consume(res, 'auth:' + req.ip, config.AUTH_RATE_LIMIT_MAX, 60000)) next();
}

module.exports = {
  limitIp: limitRequests('ip', (req) => req.ip || 'unknown'),
  limitUser: limitRequests('account', (req) => req.userId),
  limitAuth,
};
