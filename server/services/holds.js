const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const { AppError, errorResult } = require('../errors');
const { processMockPayment } = require('./payments');

const SEAT_ID_PATTERN = /^[A-Z]+[1-9]\d*$/;

const selectSeatWithHoldStmt = db.prepare(`
  SELECT
    s.id,
    s.price,
    s.status,
    s.hold_id,
    h.status AS hold_status,
    h.expires_at AS hold_expires_at
  FROM seats s
  LEFT JOIN holds h ON h.id = s.hold_id
  WHERE s.id = ?
`);

const selectHoldByIdStmt = db.prepare(`
  SELECT id, user_id, status, expires_at, total, created_at
  FROM holds
  WHERE id = ?
`);

const selectHoldSeatsStmt = db.prepare(`
  SELECT s.id, s.price, s.status, s.hold_id
  FROM hold_seats hs
  JOIN seats s ON s.id = hs.seat_id
  WHERE hs.hold_id = ?
  ORDER BY s.row_label ASC, s.number ASC
`);

const markHoldExpiredStmt = db.prepare(`
  UPDATE holds
  SET status = 'EXPIRED'
  WHERE id = ? AND status = 'ACTIVE' AND expires_at <= ?
`);

const releaseSeatsForHoldStmt = db.prepare(`
  UPDATE seats
  SET status = 'AVAILABLE', hold_id = NULL, hold_expires_at = NULL
  WHERE hold_id = ? AND status = 'HELD'
`);

const insertHoldStmt = db.prepare(`
  INSERT INTO holds (id, user_id, status, expires_at, total, created_at)
  VALUES (?, ?, 'ACTIVE', ?, ?, ?)
`);

const insertHoldSeatStmt = db.prepare(`
  INSERT INTO hold_seats (hold_id, seat_id)
  VALUES (?, ?)
`);

const markSeatHeldStmt = db.prepare(`
  UPDATE seats
  SET status = 'HELD', hold_id = ?, hold_expires_at = ?
  WHERE id = ?
`);

const insertBookingStmt = db.prepare(`
  INSERT INTO bookings (id, hold_id, user_id, seat_id, price, created_at)
  VALUES (?, ?, ?, ?, ?, ?)
`);

const markSeatSoldStmt = db.prepare(`
  UPDATE seats
  SET status = 'SOLD', hold_id = ?, hold_expires_at = NULL
  WHERE id = ?
`);

const markHoldPaidStmt = db.prepare(`
  UPDATE holds
  SET status = 'PAID'
  WHERE id = ? AND status = 'ACTIVE'
`);

// Note: phase 2 schema constrains holds.status to ('ACTIVE','PAID','EXPIRED','RELEASED').
// We store 'RELEASED' in SQLite on cancellation and expose 'CANCELLED' at the API boundary.
const markHoldReleasedStmt = db.prepare(`
  UPDATE holds
  SET status = 'RELEASED'
  WHERE id = ? AND status = 'ACTIVE'
`);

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

/**
 * Atomically holds all requested seats inside the caller's IMMEDIATE transaction.
 * Invariant: all-or-nothing — if any seat is SOLD or has an active unexpired hold,
 * no seats are modified. Expired holds are treated as AVAILABLE immediately.
 */
function createHoldInTx(userId, seatIds) {
  const now = Date.now();
  const loadedSeats = [];
  const missingSeatIds = [];

  for (const seatId of seatIds) {
    const seat = selectSeatWithHoldStmt.get(seatId);
    if (!seat) {
      missingSeatIds.push(seatId);
    } else {
      loadedSeats.push(seat);
    }
  }

  if (missingSeatIds.length > 0) {
    return errorResult(
      404,
      'NOT_FOUND',
      `Unknown seat id(s): ${missingSeatIds.join(', ')}`
    );
  }

  const unavailableSeatIds = [];
  const staleExpiredHoldIds = new Set();

  for (const seat of loadedSeats) {
    const hasLiveHold =
      seat.status === 'HELD' &&
      seat.hold_status === 'ACTIVE' &&
      seat.hold_expires_at > now;

    if (seat.status === 'SOLD' || hasLiveHold) {
      unavailableSeatIds.push(seat.id);
    } else if (seat.status === 'HELD' && seat.hold_id && seat.hold_status === 'ACTIVE') {
      // Hold exists and is ACTIVE in DB, but expires_at <= now.
      staleExpiredHoldIds.add(seat.hold_id);
    }
  }

  if (unavailableSeatIds.length > 0) {
    return errorResult(
      409,
      'SEAT_TAKEN',
      `Unavailable seat(s): ${unavailableSeatIds.join(', ')}`,
      { unavailableSeatIds }
    );
  }

  // Clean up any stale expired holds and release all their seats so HELD seats
  // always reference an ACTIVE hold.
  for (const staleHoldId of staleExpiredHoldIds) {
    markHoldExpiredStmt.run(staleHoldId, now);
    releaseSeatsForHoldStmt.run(staleHoldId);
  }

  const holdId = `hold_${crypto.randomUUID()}`;
  const expiresAt = now + config.HOLD_TTL_SECONDS * 1000;
  const totalPaise = loadedSeats.reduce((sum, s) => sum + s.price, 0);

  insertHoldStmt.run(holdId, userId, expiresAt, totalPaise, now);
  for (const seat of loadedSeats) {
    insertHoldSeatStmt.run(holdId, seat.id);
    markSeatHeldStmt.run(holdId, expiresAt, seat.id);
  }

  return {
    status: 201,
    body: {
      holdId,
      seatIds: [...seatIds],
      totalPaise,
      expiresAt,
      serverTime: now,
    },
  };
}

/**
 * Pays for an active hold inside the caller's IMMEDIATE transaction.
 * Checks order: existence -> ownership -> already paid -> expired/cancelled -> mock payment -> booking.
 * Invariant: bookings.seat_id UNIQUE constraint prevents double-selling at the DB level.
 */
function payHoldInTx(userId, holdId, simulateFail = false) {
  const now = Date.now();
  const hold = selectHoldByIdStmt.get(holdId);

  if (!hold) {
    return errorResult(404, 'NOT_FOUND', `Hold ${holdId} not found`);
  }

  // Ownership check runs before revealing paid/expired state to another user.
  if (hold.user_id !== userId) {
    return errorResult(403, 'NOT_HOLD_OWNER', 'Hold belongs to another user');
  }

  if (hold.status === 'PAID') {
    return errorResult(409, 'HOLD_ALREADY_PAID', 'Hold has already been paid');
  }

  if (
    hold.status === 'RELEASED' ||
    hold.status === 'EXPIRED' ||
    hold.expires_at <= now
  ) {
    if (hold.status === 'ACTIVE') {
      markHoldExpiredStmt.run(hold.id, now);
      releaseSeatsForHoldStmt.run(hold.id);
    }
    return errorResult(410, 'HOLD_EXPIRED', 'Hold has expired');
  }

  const seats = selectHoldSeatsStmt.all(hold.id);
  const payment = processMockPayment({
    holdId: hold.id,
    totalPaise: hold.total,
    simulateFail,
  });

  if (!payment.ok) {
    // Keep hold ACTIVE so the owner can retry payment before expiry.
    return errorResult(402, 'PAYMENT_FAILED', 'Mock payment was declined');
  }

  const bookingIds = [];
  const seatIds = [];

  for (const seat of seats) {
    const bookingId = `bkg_${crypto.randomUUID()}`;
    insertBookingStmt.run(bookingId, hold.id, userId, seat.id, seat.price, now);
    markSeatSoldStmt.run(hold.id, seat.id);
    bookingIds.push(bookingId);
    seatIds.push(seat.id);
  }

  markHoldPaidStmt.run(hold.id);

  return {
    status: 200,
    body: {
      holdId: hold.id,
      bookingIds,
      seatIds,
      totalPaise: hold.total,
      paymentReference: payment.reference,
    },
  };
}

/**
 * Releases an active hold owned by the caller inside the caller's IMMEDIATE transaction.
 * Safe to repeat if the hold is already cancelled/released or expired.
 */
function releaseHoldInTx(userId, holdId) {
  const hold = selectHoldByIdStmt.get(holdId);

  if (!hold) {
    return errorResult(404, 'NOT_FOUND', `Hold ${holdId} not found`);
  }

  if (hold.user_id !== userId) {
    return errorResult(403, 'NOT_HOLD_OWNER', 'Hold belongs to another user');
  }

  if (hold.status === 'PAID') {
    return errorResult(409, 'HOLD_ALREADY_PAID', 'Paid holds cannot be cancelled');
  }

  if (hold.status === 'ACTIVE') {
    markHoldReleasedStmt.run(hold.id);
    releaseSeatsForHoldStmt.run(hold.id);
  }

  return {
    status: 200,
    body: {
      holdId: hold.id,
      status: 'CANCELLED',
    },
  };
}

module.exports = {
  validateHoldInput,
  validatePayInput,
  createHoldInTx,
  payHoldInTx,
  releaseHoldInTx,
};
