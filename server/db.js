const { Pool, types } = require('pg');
const { databaseConfig } = require('./config');

// pg returns int8 (timestamps in ms, COUNT and SUM) as strings by default.
// Keep the API numeric, and fail instead of silently rounding unsafe values.
function safeInteger(value) {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new RangeError('Unsafe PostgreSQL integer');
  return number;
}

const pool = new Pool({
  ...databaseConfig(process.env.DATABASE_URL),
  types: {
    getTypeParser(oid, format) {
      if (oid === types.builtins.INT8 && format !== 'binary') return safeInteger;
      return types.getTypeParser(oid, format);
    },
  },
});

pool.on('error', (err) => console.error('Idle PostgreSQL connection error:', err.message));

async function nowMs(client) {
  const { rows } = await client.query(
    'SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS ms'
  );
  return rows[0].ms;
}

async function transaction(work, { readOnly = false, reset = false } = {}) {
  const client = await pool.connect();
  let discard = false;
  try {
    if (readOnly) {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    } else {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      // Writers can run together. The demo reset must exclude all of them
      // before touching seats, holds or idempotency records in bulk.
      await client.query(reset
        ? 'SELECT pg_advisory_xact_lock(500, 1)'
        : 'SELECT pg_advisory_xact_lock_shared(500, 1)');
    }
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true;
    }
    throw err;
  } finally {
    client.release(discard);
  }
}

module.exports = { pool, transaction, nowMs };
