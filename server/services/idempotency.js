const crypto = require('crypto');
const db = require('../db');
const { AppError, formatError } = require('../errors');

const selectIdempotencyStmt = db.prepare(`
  SELECT request_hash, response_json, status_code
  FROM idempotency_keys
  WHERE user_id = ? AND key = ?
`);

const insertIdempotencyStmt = db.prepare(`
  INSERT INTO idempotency_keys (user_id, key, request_hash, response_json, status_code, created_at)
  VALUES (?, ?, ?, ?, ?, ?)
`);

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
    const sorted = {};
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
  return raw.trim();
}

/**
 * Wraps a mutating handler so idempotency lookup, business logic, and
 * response storage execute atomically inside a single IMMEDIATE transaction.
 * Concurrent duplicate requests serialize on the SQLite write lock so the
 * business logic can never run twice for the same key.
 */
function runIdempotent(req, handlerFn, options = {}) {
  const key = extractIdempotencyKey(req);

  if (typeof options.validate === 'function') {
    options.validate(req);
  }

  const userId = req.userId;
  const path = `${req.baseUrl}${req.path}`;
  const requestHash = computeRequestHash(req.method, path, req.body, userId);

  const tx = db.transaction(() => {
    const existing = selectIdempotencyStmt.get(userId, key);
    if (existing) {
      if (existing.request_hash !== requestHash) {
        return {
          status: 422,
          body: formatError(
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used with a different request'
          ),
          replay: false,
        };
      }

      return {
        status: existing.status_code,
        body: JSON.parse(existing.response_json),
        replay: true,
      };
    }

    const result = handlerFn();

    // Persist 2xx successes and deterministic 4xx business failures (402/403/404/409/410),
    // but never store 400 validation errors or 500 server errors.
    if (result.status !== 400 && result.status < 500) {
      insertIdempotencyStmt.run(
        userId,
        key,
        requestHash,
        JSON.stringify(result.body),
        result.status,
        Date.now()
      );
    }

    return {
      status: result.status,
      body: result.body,
      replay: false,
    };
  });

  return tx.immediate();
}

module.exports = {
  runIdempotent,
  computeRequestHash,
};
