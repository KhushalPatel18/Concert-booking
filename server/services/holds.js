const crypto = require('crypto');
const config = require('../config');
const { nowMs } = require('../db');
const { AppError, errorResult } = require('../errors');
const { processMockPayment } = require('./payments');

const SEAT_ID_PATTERN = /^[A-Z]+[1-9]\d*$/;

function validateHoldInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

  const { seatIds } = body;
  if (!Array.isArray(seatIds) || seatIds.length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'seatIds must be a non-empty array');
  }

  if (seatIds.length > config.MAX_SEATS_PER_HOLD) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Cannot hold more than ${config.MAX_SEATS_PER_HOLD} seats at once`
    );
  }

  const seen = new Set();
  for (const id of seatIds) {
    if (typeof id !== 'string' || !SEAT_ID_PATTERN.test(id)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Invalid seat id: ${String(id)}`);
    }
    if (seen.has(id)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Duplicate seat id: ${id}`);
    }
    seen.add(id);
  }

  return seatIds;
}

function validatePayInput(body) {
  if (body !== undefined && (body === null || typeof body !== 'object' || Array.isArray(body))) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }
}

// Lock only the requested seats, always in venue order. In READ COMMITTED a
// waiting FOR UPDATE returns the latest row, including its current deadline.
// Never expand this lock set to the other seats of a previous, expired hold.
async function createHoldInTx(client, userId, seatIds) {
  // Serialize different keys and different sessions for the same customer,
  // even when the requested seat sets do not overlap. NO KEY UPDATE is
  // compatible with the FK checks performed by payment and replay inserts.
  await client.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
  const { rows: seats } = await client.query(`
    SELECT id, price, status, hold_expires_at
    FROM seats WHERE id = ANY($1::text[])
    ORDER BY row_label, number FOR UPDATE
  `, [seatIds]);
  const byId = new Map(seats.map((seat) => [seat.id, seat]));
  const missing = seatIds.filter((id) => !byId.has(id));
  if (missing.length) {
    return errorResult(404, 'NOT_FOUND', `Unknown seat id(s): ${missing.join(', ')}`);
  }

  // Sample the database clock after any lock wait, never at BEGIN.
  const now = await nowMs(client);
  const unavailableSeatIds = seatIds.filter((id) => {
    const seat = byId.get(id);
    return seat.status === 'SOLD' || (seat.status === 'HELD' && seat.hold_expires_at > now);
  });
  if (unavailableSeatIds.length) {
    return errorResult(
      409,
      'SEAT_TAKEN',
      `Unavailable seat(s): ${unavailableSeatIds.join(', ')}`,
      { unavailableSeatIds }
    );
  }

  const active = await client.query(`
    SELECT 1 FROM holds WHERE user_id = $1 AND status = 'ACTIVE' AND expires_at > $2
    LIMIT 1
  `, [userId, now]);
  if (active.rowCount) {
    return errorResult(409, 'ACTIVE_HOLD_EXISTS', 'Pay for or release your current hold first.');
  }

  const holdId = `hold_${crypto.randomUUID()}`;
  const expiresAt = now + config.HOLD_TTL_SECONDS * 1000;
  const totalPaise = seats.reduce((sum, seat) => sum + seat.price, 0);
  await client.query(`
    INSERT INTO holds (id, user_id, status, expires_at, total, created_at)
    VALUES ($1, $2, 'ACTIVE', $3, $4, $5)
  `, [holdId, userId, expiresAt, totalPaise, now]);
  await client.query(`
    INSERT INTO hold_seats (hold_id, seat_id)
    SELECT $1, unnest($2::text[])
  `, [holdId, seatIds]);
  await client.query(`
    UPDATE seats SET status = 'HELD', hold_id = $1, hold_expires_at = $2
    WHERE id = ANY($3::text[])
  `, [holdId, expiresAt, seatIds]);

  return {
    status: 201,
    changed: true,
    body: { holdId, seatIds, totalPaise, expiresAt, serverTime: now },
  };
}

// Payment, cancellation and cleanup take hold locks before seat locks.
// Membership is historical. The seat's current hold_id determines ownership.
async function lockOwnedHold(client, userId, holdId, cancelling = false) {
  const { rows: [hold] } = await client.query(
    'SELECT * FROM holds WHERE id = $1 FOR UPDATE', [holdId]
  );
  if (!hold) {
    return { error: errorResult(404, 'NOT_FOUND', `Hold ${holdId} not found`) };
  }
  if (hold.user_id !== userId) {
    return { error: errorResult(403, 'NOT_HOLD_OWNER', 'Hold belongs to another user') };
  }
  if (hold.status === 'PAID') {
    const message = cancelling ? 'Paid holds cannot be cancelled' : 'Hold has already been paid';
    return { error: errorResult(409, 'HOLD_ALREADY_PAID', message) };
  }
  if (hold.status !== 'ACTIVE') return { hold };

  const { rows: seats } = await client.query(`
    SELECT s.id, s.price, s.status, s.hold_id
    FROM hold_seats hs JOIN seats s ON s.id = hs.seat_id
    WHERE hs.hold_id = $1
    ORDER BY s.row_label, s.number FOR UPDATE OF s
  `, [holdId]);
  return { hold, seats };
}

// Call only with the relevant hold and seat rows locked. A former member
// may have been re-held or sold since expiry. Leave its new owner alone.
async function freeHeldSeats(client, holdIds) {
  await client.query(`
    UPDATE seats SET status = 'AVAILABLE', hold_id = NULL, hold_expires_at = NULL
    WHERE hold_id = ANY($1::text[]) AND status = 'HELD'
  `, [holdIds]);
}

async function payHoldInTx(client, userId, holdId, simulateFail = false) {
  const { hold, seats, error } = await lockOwnedHold(client, userId, holdId);
  if (error) return error;

  const now = await nowMs(client);
  if (hold.status !== 'ACTIVE' || hold.expires_at <= now) {
    const expired = errorResult(410, 'HOLD_EXPIRED', 'Hold has expired');
    if (hold.status === 'ACTIVE') {
      await client.query("UPDATE holds SET status = 'EXPIRED' WHERE id = $1", [holdId]);
      await freeHeldSeats(client, [holdId]);
      expired.changed = true;
    }
    return expired;
  }

  if (!seats.length || seats.some((seat) => seat.status !== 'HELD' || seat.hold_id !== holdId)) {
    throw new Error('Active hold no longer owns all its seats');
  }
  const payment = processMockPayment({ simulateFail });
  if (!payment.ok) {
    return errorResult(402, 'PAYMENT_FAILED', 'Mock payment was declined');
  }

  const seatIds = seats.map((seat) => seat.id);
  const bookingIds = seats.map(() => `bkg_${crypto.randomUUID()}`);
  await client.query(`
    INSERT INTO bookings (id, hold_id, user_id, seat_id, price, created_at)
    SELECT booking_id, $1, $2, seat_id, price, $3
    FROM unnest($4::text[], $5::text[], $6::int[]) AS b(booking_id, seat_id, price)
  `, [holdId, userId, now, bookingIds, seatIds, seats.map((seat) => seat.price)]);
  await client.query(`
    UPDATE seats SET status = 'SOLD', hold_expires_at = NULL
    WHERE id = ANY($1::text[])
  `, [seatIds]);
  await client.query(`
    UPDATE holds SET status = 'PAID', payment_reference = $2 WHERE id = $1
  `, [holdId, payment.reference]);

  return {
    status: 200,
    changed: true,
    body: { holdId, bookingIds, seatIds, totalPaise: hold.total, paymentReference: payment.reference },
  };
}

async function releaseHoldInTx(client, userId, holdId) {
  const { hold, error } = await lockOwnedHold(client, userId, holdId, true);
  if (error) return error;
  const changed = hold.status === 'ACTIVE';
  if (changed) {
    await client.query("UPDATE holds SET status = 'RELEASED' WHERE id = $1", [holdId]);
    await freeHeldSeats(client, [holdId]);
  }
  return { status: 200, changed, body: { holdId, status: 'CANCELLED' } };
}

module.exports = {
  validateHoldInput,
  validatePayInput,
  createHoldInTx,
  payHoldInTx,
  releaseHoldInTx,
  freeHeldSeats,
};
