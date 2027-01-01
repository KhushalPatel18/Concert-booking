const crypto = require('crypto');
const config = require('../config');
const { DEFAULT_SHOW_ID } = require('../constants');
const { nowMs } = require('../db');
const { AppError, errorResult } = require('../errors');
const { processMockPayment } = require('./payments');

const SEAT_ID_PATTERN = /^[A-Z]+[1-9]\d*$/;
const SHOW_ID_PATTERN = /^[A-Za-z0-9_-]{1,120}$/;

function validateShowId(rawShowId) {
  if (rawShowId === undefined || rawShowId === null || rawShowId === '') {
    return DEFAULT_SHOW_ID;
  }
  if (typeof rawShowId !== 'string' || !SHOW_ID_PATTERN.test(rawShowId)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid showId');
  }
  return rawShowId;
}

function validateHoldInput(body, routeShowId) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

  if (routeShowId !== undefined) {
    validateShowId(routeShowId);
    if (body.showId !== undefined && body.showId !== routeShowId) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Body showId must match route showId');
    }
  } else if (body.showId !== undefined) {
    validateShowId(body.showId);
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

function generateBookingReference() {
  const year = new Date().getUTCFullYear();
  return `CB-${year}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

function generateTicketCode() {
  return `TKT-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
}

// Lock order across the entire backend:
//   createHoldInTx: idempotency advisory lock -> (userId, showId) advisory lock -> show FOR SHARE -> seats ORDER BY row_label, number FOR UPDATE
//   payHoldInTx:    idempotency advisory lock -> hold FOR UPDATE -> show FOR SHARE -> seats ORDER BY row_label, number FOR UPDATE
//   releaseHoldInTx: idempotency advisory lock -> hold FOR UPDATE -> seats ORDER BY row_label, number FOR UPDATE
//   admin show edits: show FOR UPDATE -> seats ORDER BY row_label, number FOR UPDATE (never locks holds FOR UPDATE)
//   sweeper:        holds FOR UPDATE SKIP LOCKED -> seats ORDER BY show_id, row_label, number FOR UPDATE
async function createHoldInTx(client, userId, seatIds, showId = DEFAULT_SHOW_ID) {
  const targetShowId = validateShowId(showId);

  // Serialize different keys and sessions for the SAME customer in the SAME show,
  // allowing the same customer to hold seats concurrently in DIFFERENT shows.
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 42))', [
    JSON.stringify([userId, targetShowId]),
  ]);
  await client.query('SELECT id FROM users WHERE id = $1 FOR KEY SHARE', [userId]);

  // Concert edits lock every affected show. Read the joined event in a
  // fresh statement after waiting so a draft transition cannot slip through.
  await client.query('SELECT id FROM shows WHERE id = $1 FOR SHARE', [targetShowId]);
  const { rows: [show] } = await client.query(`
    SELECT sh.id, sh.status AS show_status, sh.booking_opens_at, sh.booking_closes_at,
           e.status AS event_status,
           floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS server_time
    FROM shows sh
    JOIN events e ON e.id = sh.event_id
    WHERE sh.id = $1
  `, [targetShowId]);
  if (!show || show.event_status === 'DRAFT' || show.event_status === 'ARCHIVED' || show.show_status === 'ARCHIVED') {
    return errorResult(404, 'NOT_FOUND', `Show ${targetShowId} not found`);
  }

  const preNow = show.server_time;
  const opensMs = new Date(show.booking_opens_at).getTime();
  const closesMs = new Date(show.booking_closes_at).getTime();
  if (show.event_status === 'CANCELLED' || show.show_status === 'CANCELLED') {
    return errorResult(409, 'SHOW_UNAVAILABLE', 'This show has been cancelled and cannot be booked.');
  }
  if (show.show_status === 'SOLD_OUT') {
    return errorResult(409, 'SHOW_UNAVAILABLE', 'This show is sold out.');
  }
  if (preNow < opensMs) {
    return errorResult(409, 'SHOW_UNAVAILABLE', 'Booking for this show has not opened yet.');
  }
  if (preNow > closesMs) {
    return errorResult(409, 'SHOW_UNAVAILABLE', 'The booking window for this show has closed.');
  }
  if (show.show_status !== 'ON_SALE') {
    return errorResult(409, 'SHOW_UNAVAILABLE', 'This show is not currently open for booking.');
  }

  const { rows: seats } = await client.query(`
    SELECT s.id, pt.price_paise AS price, s.status, s.hold_id, s.hold_expires_at
    FROM seats s
    JOIN pricing_tiers pt ON pt.id = s.tier_id AND pt.show_id = s.show_id
    WHERE s.show_id = $1 AND s.id = ANY($2::text[])
    ORDER BY s.row_label, s.number
    FOR UPDATE OF s
  `, [targetShowId, seatIds]);
  const byId = new Map(seats.map((seat) => [seat.id, seat]));
  const missing = seatIds.filter((id) => !byId.has(id));
  if (missing.length) {
    return errorResult(404, 'NOT_FOUND', `Unknown seat id(s): ${missing.join(', ')}`);
  }

  // Sample the database clock after any lock wait, never at BEGIN.
  const now = await nowMs(client);
  if (now > closesMs) {
    return errorResult(409, 'SHOW_UNAVAILABLE', 'The booking window for this show has closed.');
  }

  const unavailableSeatIds = seatIds.filter((id) => {
    const seat = byId.get(id);
    return (
      seat.status === 'SOLD' ||
      seat.status === 'BLOCKED' ||
      (seat.status === 'HELD' && seat.hold_expires_at > now)
    );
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
    SELECT 1 FROM holds
    WHERE user_id = $1 AND show_id = $2 AND status = 'ACTIVE' AND expires_at > $3
    LIMIT 1
  `, [userId, targetShowId, now]);
  if (active.rowCount) {
    return errorResult(409, 'ACTIVE_HOLD_EXISTS', 'Pay for or release your current hold for this show first.');
  }

  const holdId = `hold_${crypto.randomUUID()}`;
  const expiresAt = now + config.HOLD_TTL_SECONDS * 1000;
  const totalPaise = seats.reduce((sum, seat) => sum + seat.price, 0);
  await client.query(`
    INSERT INTO holds (id, show_id, user_id, status, expires_at, total, created_at)
    VALUES ($1, $2, $3, 'ACTIVE', $4, $5, $6)
  `, [holdId, targetShowId, userId, expiresAt, totalPaise, now]);
  await client.query(`
    INSERT INTO hold_seats (hold_id, show_id, seat_id)
    SELECT $1, $2, unnest($3::text[])
  `, [holdId, targetShowId, seatIds]);
  await client.query(`
    UPDATE seats s
    SET status = 'HELD', hold_id = $1, hold_expires_at = $2, price = pt.price_paise
    FROM pricing_tiers pt
    WHERE s.show_id = $3
      AND s.id = ANY($4::text[])
      AND pt.id = s.tier_id
      AND pt.show_id = s.show_id
  `, [holdId, expiresAt, targetShowId, seatIds]);

  // Retire fully displaced holds without waiting on checkout's hold lock.
  // Partially displaced holds remain logically expired by their deadline.
  const displaced = seats.filter((s) => s.status === 'HELD').map((s) => s.hold_id);
  if (config.SERVERLESS && displaced.length) {
    await client.query(`
      UPDATE holds SET status = 'EXPIRED' WHERE id IN (
        SELECT h.id FROM holds h
        WHERE h.show_id = $1 AND h.id = ANY($2::text[])
          AND h.status = 'ACTIVE' AND h.expires_at <= $3
          AND NOT EXISTS (
            SELECT 1 FROM seats s WHERE s.show_id = h.show_id AND s.hold_id = h.id
          )
        ORDER BY h.id FOR UPDATE OF h SKIP LOCKED
      )
    `, [targetShowId, displaced, now]);
  }

  return {
    status: 201,
    changed: true,
    showId: targetShowId,
    body: { holdId, showId: targetShowId, seatIds, totalPaise, expiresAt, serverTime: now },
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

  let show = null;
  if (!cancelling) {
    const showRes = await client.query(`
      SELECT sh.status AS show_status, e.status AS event_status
      FROM shows sh
      JOIN events e ON e.id = sh.event_id
      WHERE sh.id = $1
      FOR SHARE OF sh
    `, [hold.show_id]);
    show = showRes.rows[0] || null;
  }

  const { rows: seats } = await client.query(`
    SELECT s.id, s.price, s.status, s.hold_id
    FROM hold_seats hs
    JOIN seats s ON s.show_id = hs.show_id AND s.id = hs.seat_id
    WHERE hs.hold_id = $1 AND hs.show_id = $2
    ORDER BY s.row_label, s.number
    FOR UPDATE OF s
  `, [holdId, hold.show_id]);
  return { hold, show, seats };
}

// Call only with the relevant hold and seat rows locked. A former member
// may have been re-held or sold since expiry. Leave its new owner alone, and
// resync returned seats to their current pricing tier price.
async function freeHeldSeats(client, holdIds) {
  await client.query(`
    UPDATE seats s
    SET status = 'AVAILABLE', hold_id = NULL, hold_expires_at = NULL, price = pt.price_paise
    FROM pricing_tiers pt
    WHERE s.hold_id = ANY($1::text[])
      AND s.status = 'HELD'
      AND pt.id = s.tier_id
      AND pt.show_id = s.show_id
  `, [holdIds]);
}

async function payHoldInTx(client, userId, holdId, simulateFail = false) {
  const { hold, show, seats, error } = await lockOwnedHold(client, userId, holdId);
  if (error) return error;

  const now = await nowMs(client);
  if (hold.status !== 'ACTIVE' || hold.expires_at <= now) {
    const expired = errorResult(410, 'HOLD_EXPIRED', 'Hold has expired');
    if (hold.status === 'ACTIVE') {
      await client.query("UPDATE holds SET status = 'EXPIRED' WHERE id = $1", [holdId]);
      await freeHeldSeats(client, [holdId]);
      expired.changed = true;
      expired.showId = hold.show_id;
    }
    return expired;
  }

  if (
    !show ||
    show.event_status === 'CANCELLED' ||
    show.event_status === 'ARCHIVED' ||
    show.event_status === 'DRAFT' ||
    show.show_status === 'CANCELLED' ||
    show.show_status === 'ARCHIVED'
  ) {
    return errorResult(409, 'SHOW_UNAVAILABLE', 'This show is no longer available for payment.');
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
  const ticketCodes = seats.map(() => generateTicketCode());
  const bookingReference = generateBookingReference();

  await client.query(`
    INSERT INTO bookings (id, show_id, hold_id, user_id, seat_id, ticket_code, price, created_at)
    SELECT booking_id, $1, $2, $3, seat_id, ticket_code, price, $4
    FROM unnest($5::text[], $6::text[], $7::text[], $8::int[]) AS b(booking_id, seat_id, ticket_code, price)
  `, [hold.show_id, holdId, userId, now, bookingIds, seatIds, ticketCodes, seats.map((seat) => seat.price)]);
  await client.query(`
    UPDATE seats SET status = 'SOLD', hold_expires_at = NULL
    WHERE show_id = $1 AND id = ANY($2::text[])
  `, [hold.show_id, seatIds]);
  await client.query(`
    UPDATE holds SET status = 'PAID', payment_reference = $2, booking_reference = $3
    WHERE id = $1
  `, [holdId, payment.reference, bookingReference]);

  return {
    status: 200,
    changed: true,
    showId: hold.show_id,
    body: {
      holdId,
      showId: hold.show_id,
      bookingReference,
      bookingIds,
      ticketCodes,
      seatIds,
      totalPaise: hold.total,
      paymentReference: payment.reference,
      simulated: true,
    },
  };
}

async function releaseHoldInTx(client, userId, holdId) {
  const { hold, error } = await lockOwnedHold(client, userId, holdId, true);
  if (error) return error;
  const changed = hold.status === 'ACTIVE';
  if (changed) {
    await client.query(`
      UPDATE holds SET status = CASE
        WHEN expires_at <= floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint
          THEN 'EXPIRED' ELSE 'RELEASED' END
      WHERE id = $1
    `, [holdId]);
    await freeHeldSeats(client, [holdId]);
  }
  return { status: 200, changed, showId: hold.show_id, body: { holdId, showId: hold.show_id, status: 'CANCELLED' } };
}

module.exports = {
  validateShowId,
  validateHoldInput,
  validatePayInput,
  createHoldInTx,
  payHoldInTx,
  releaseHoldInTx,
  freeHeldSeats,
};
