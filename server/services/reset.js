const db = require('../db');
const { bumpVersion } = require('./events');

const clearBookingsStmt = db.prepare('DELETE FROM bookings');
const clearHoldSeatsStmt = db.prepare('DELETE FROM hold_seats');
const clearHoldsStmt = db.prepare('DELETE FROM holds');
const clearIdempotencyStmt = db.prepare('DELETE FROM idempotency_keys');
const resetSeatsStmt = db.prepare(`
  UPDATE seats
  SET status = 'AVAILABLE', hold_id = NULL, hold_expires_at = NULL
`);
const countSeatsStmt = db.prepare('SELECT COUNT(*) AS count FROM seats');

/**
 * Resets all bookings, holds, and idempotency records so every seat returns to AVAILABLE.
 * Runs inside a single IMMEDIATE transaction and bumps the SSE/cache version.
 */
function resetAllSeats() {
  const tx = db.transaction(() => {
    clearBookingsStmt.run();
    clearHoldSeatsStmt.run();
    clearHoldsStmt.run();
    clearIdempotencyStmt.run();
    resetSeatsStmt.run();
    return countSeatsStmt.get().count;
  });

  const seatCount = tx.immediate();
  bumpVersion();
  return { ok: true, seats: seatCount };
}

module.exports = { resetAllSeats };
