const config = require('../config');
const db = require('../db');

const seatCountsStmt = `
  SELECT
    COUNT(*) AS total,
    SUM(CASE WHEN s.status = 'SOLD' THEN 1 ELSE 0 END) AS sold,
    SUM(
      CASE
        WHEN s.status = 'HELD' AND h.status = 'ACTIVE' AND h.expires_at > $1
        THEN 1 ELSE 0
      END
    ) AS held
  FROM seats s
  LEFT JOIN holds h ON h.id = s.hold_id
`;

const holdCountsStmt = `
  SELECT
    SUM(CASE WHEN status = 'ACTIVE' AND expires_at > $1 THEN 1 ELSE 0 END) AS active,
    SUM(CASE WHEN status = 'PAID' THEN 1 ELSE 0 END) AS paid,
    SUM(CASE WHEN status = 'RELEASED' THEN 1 ELSE 0 END) AS cancelled,
    SUM(CASE WHEN status = 'EXPIRED' OR (status = 'ACTIVE' AND expires_at <= $1) THEN 1 ELSE 0 END) AS expired
  FROM holds
`;

const bookingSummaryStmt = `
  SELECT
    COUNT(*) AS count,
    COALESCE(SUM(price), 0) AS "revenuePaise"
  FROM bookings
`;

const duplicateBookingsStmt = `
  SELECT seat_id, COUNT(*) AS cnt
  FROM bookings
  GROUP BY seat_id
  HAVING COUNT(*) > 1
`;

const invalidBookingsStmt = `
  SELECT b.id AS booking_id, b.seat_id, s.status AS seat_status, h.status AS hold_status
  FROM bookings b
  LEFT JOIN seats s ON s.id = b.seat_id
  LEFT JOIN holds h ON h.id = b.hold_id
  WHERE s.id IS NULL OR s.status != 'SOLD' OR h.id IS NULL OR h.status != 'PAID'
`;

const invalidHeldSeatsStmt = `
  SELECT s.id AS seat_id, s.hold_id, h.status AS hold_status
  FROM seats s
  LEFT JOIN holds h ON h.id = s.hold_id
  LEFT JOIN hold_seats hs ON hs.hold_id = s.hold_id AND hs.seat_id = s.id
  WHERE s.status = 'HELD'
    AND (s.hold_id IS NULL OR h.id IS NULL OR h.status != 'ACTIVE' OR hs.hold_id IS NULL)
`;

const seatInMultipleActiveHoldsStmt = `
  SELECT hs.seat_id, COUNT(*) AS cnt
  FROM hold_seats hs
  JOIN holds h ON h.id = hs.hold_id
  WHERE h.status = 'ACTIVE' AND h.expires_at > $1
  GROUP BY hs.seat_id
  HAVING COUNT(*) > 1
`;

const brokenActiveHoldSeatsStmt = `
  SELECT hs.hold_id, hs.seat_id, s.status AS seat_status, s.hold_id AS seat_hold_id, h.expires_at
  FROM hold_seats hs
  JOIN holds h ON h.id = hs.hold_id
  LEFT JOIN seats s ON s.id = hs.seat_id
  WHERE h.status = 'ACTIVE' AND h.expires_at > $1
    AND (s.id IS NULL OR s.status != 'HELD' OR s.hold_id IS DISTINCT FROM hs.hold_id)
`;

/**
 * Returns aggregate seat/hold/booking stats and runs all integrity checks
 * inside a single read snapshot so counts and checks observe the same DB state.
 */
async function readIntegrity() {
  return db.transaction(async (client) => {
    const now = await db.nowMs(client);
    const expectedSeats = config.SEAT_ROWS * config.SEATS_PER_ROW;

    const { rows: [seatRow] } = await client.query(seatCountsStmt, [now]);
    const totalSeats = seatRow.total || 0;
    const sold = seatRow.sold || 0;
    const held = seatRow.held || 0;
    const available = totalSeats - sold - held;

    const { rows: [holdRow] } = await client.query(holdCountsStmt, [now]);
    const { rows: [bookingRow] } = await client.query(bookingSummaryStmt);

    const violations = [];

    // 1. Total seats equals expected seeded count (500).
    if (totalSeats !== expectedSeats) {
      violations.push(`Expected ${expectedSeats} seats, found ${totalSeats}`);
    }

    // 2. Number of SOLD seats equals number of bookings.
    if (sold !== bookingRow.count) {
      violations.push(
        `SOLD seats (${sold}) does not equal bookings (${bookingRow.count})`
      );
    }

    // 3. No seat has more than one booking.
    const { rows: dupBookings } = await client.query(duplicateBookingsStmt);
    if (dupBookings.length > 0) {
      violations.push(
        `Seat(s) have multiple bookings: ${dupBookings.map((r) => r.seat_id).join(', ')}`
      );
    }

    // 4. Every booking's seat has status SOLD and belongs to a PAID hold.
    const { rows: badBookings } = await client.query(invalidBookingsStmt);
    if (badBookings.length > 0) {
      violations.push(
        `Booking(s) point to non-SOLD seat or non-PAID hold: ${badBookings
          .map((r) => r.booking_id)
          .join(', ')}`
      );
    }

    // 5. Every HELD seat belongs to exactly one ACTIVE hold.
    const { rows: badHeldSeats } = await client.query(invalidHeldSeatsStmt);
    if (badHeldSeats.length > 0) {
      violations.push(
        `HELD seat(s) missing valid ACTIVE hold link: ${badHeldSeats
          .map((r) => r.seat_id)
          .join(', ')}`
      );
    }

    // 6. No seat appears in two ACTIVE holds.
    const { rows: multiActiveSeats } = await client.query(seatInMultipleActiveHoldsStmt, [now]);
    if (multiActiveSeats.length > 0) {
      violations.push(
        `Seat(s) appear in multiple ACTIVE holds: ${multiActiveSeats
          .map((r) => r.seat_id)
          .join(', ')}`
      );
    }

    // 7. Every hold_seats row of an ACTIVE hold points to a HELD seat (stale expired tolerated if expires_at <= now).
    const { rows: brokenActiveRows } = await client.query(brokenActiveHoldSeatsStmt, [now]);
    if (brokenActiveRows.length > 0) {
      violations.push(
        `ACTIVE hold_seats row(s) inconsistent with seat state: ${brokenActiveRows
          .map((r) => `${r.hold_id}:${r.seat_id}`)
          .join(', ')}`
      );
    }

    const stats = {
      ok: violations.length === 0,
      serverTime: now,
      seats: {
        total: totalSeats,
        available,
        held,
        sold,
      },
      holds: {
        active: holdRow.active || 0,
        paid: holdRow.paid || 0,
        cancelled: holdRow.cancelled || 0,
        expired: holdRow.expired || 0,
      },
      bookings: {
        count: bookingRow.count,
        revenuePaise: bookingRow.revenuePaise,
      },
      violations,
    };
    return { stats, oversell: dupBookings.length };
  }, { readOnly: true });
}

async function getStats() {
  const { stats } = await readIntegrity();
  return stats;
}

module.exports = { getStats, readIntegrity };
