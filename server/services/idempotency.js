const crypto = require('crypto');
const db = require('../db');
const { AppError, formatError } = require('../errors');

function canonicalizeValue(value, keyName) {
  if (Array.isArray(value)) {
    const mapped = value.map((item) => canonicalizeValue(item));
    // Sort seatIds so request order does not change the idempotency hash.
    if (keyName === 'seatIds') {
      return [...mapped].sort();
    }
    return mapped;
  }

  if (value !== null && typeof value === 'object') {
    const sorted = Object.create(null);
    for (const k of Object.keys(value).sort()) {
      sorted[k] = canonicalizeValue(value[k], k);
    }
    return sorted;
  }

  return value;
}

function computeRequestHash(method, path, body, userId) {
  const payload = JSON.stringify({
    method,
    path,
    body: canonicalizeValue(body === undefined ? null : body),
    userId,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function extractIdempotencyKey(req) {
  const raw = req.get('Idempotency-Key');
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new AppError(
      400,
      'MISSING_IDEMPOTENCY_KEY',
      'Idempotency-Key header is required on mutating requests'
    );
  }
  if (raw.length > 255) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Idempotency-Key is too long');
  }
  return raw.trim();
}

async function runIdempotent(req, handlerFn, options = {}) {
  const key = extractIdempotencyKey(req);
  const userId = req.userId;
  const path = `${req.baseUrl}${req.path}`;
  const requestHash = computeRequestHash(req.method, path, req.body, userId);

  return db.transaction(async (client) => {
    // FOR UPDATE cannot lock an absent key. This transaction-scoped lock
    // covers the first request too. A hash collision only adds a wait.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      JSON.stringify([userId, key]),
    ]);
    // A separate READ COMMITTED statement sees the previous owner's commit.
    const { rows: [existing] } = await client.query(`
      SELECT request_hash, response_json, status_code
      FROM idempotency_keys WHERE user_id = $1 AND key = $2
    `, [userId, key]);
    if (existing) {
      if (existing.request_hash !== requestHash) {
        return {
          status: 422,
          body: formatError(
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used with a different request'
          ),
        };
      }
      return { status: existing.status_code, body: existing.response_json, replay: true };
    }

    // Validation throws, so invalid inputs and unexpected errors roll back.
    options.validate?.(req);
    const result = await handlerFn(client);
    await client.query(`
      INSERT INTO idempotency_keys (user_id, key, request_hash, response_json, status_code)
      VALUES ($1, $2, $3, $4, $5)
    `, [userId, key, requestHash, JSON.stringify(result.body), result.status]);
    return result;
  });
}

module.exports = { runIdempotent };
