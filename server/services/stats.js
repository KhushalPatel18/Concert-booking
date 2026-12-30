const db = require('../db');

/**
 * Returns aggregate seat/hold/booking stats and runs all integrity checks
 * inside a single read snapshot. Optionally scoped to a single showId.
 */
async function readIntegrity(showId = null) {
  return db.transaction(async (client) => {
    const now = await db.nowMs(client);
    const params = showId ? [now, showId] : [now];
    const seatFilter = showId ? 'WHERE s.show_id = $2' : '';
    const holdFilter = showId ? 'WHERE show_id = $2' : '';
    const bookingFilter = showId ? 'WHERE show_id = $1' : '';
    const bookingParams = showId ? [showId] : [];

    const expectedRes = showId
      ? await client.query('SELECT COALESCE(SUM(seat_rows * seats_per_row), 0) AS expected FROM shows WHERE id = $1', [showId])
      : await client.query('SELECT COALESCE(SUM(seat_rows * seats_per_row), 0) AS expected FROM shows');
    const expectedSeats = expectedRes.rows[0].expected || 0;

    const { rows: [seatRow] } = await client.query(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN s.status = 'SOLD' THEN 1 ELSE 0 END) AS sold,
        SUM(CASE WHEN s.status = 'BLOCKED' THEN 1 ELSE 0 END) AS blocked,
        SUM(
          CASE
            WHEN s.status = 'HELD' AND h.status = 'ACTIVE' AND h.expires_at > $1
            THEN 1 ELSE 0
          END
        ) AS held
      FROM seats s
      LEFT JOIN holds h ON h.id = s.hold_id AND h.show_id = s.show_id
      ${seatFilter}
    `, params);

    const totalSeats = seatRow.total || 0;
    const sold = seatRow.sold || 0;
    const blocked = seatRow.blocked || 0;
    const held = seatRow.held || 0;
    const available = totalSeats - sold - held - blocked;

    const { rows: [holdRow] } = await client.query(`
      SELECT
        SUM(CASE WHEN status = 'ACTIVE' AND expires_at > $1 THEN 1 ELSE 0 END) AS active,
        SUM(CASE WHEN status = 'PAID' THEN 1 ELSE 0 END) AS paid,
        SUM(CASE WHEN status = 'RELEASED' THEN 1 ELSE 0 END) AS cancelled,
        SUM(CASE WHEN status = 'EXPIRED' OR (status = 'ACTIVE' AND expires_at <= $1) THEN 1 ELSE 0 END) AS expired
      FROM holds
      ${holdFilter}
    `, params);

    const { rows: [bookingRow] } = await client.query(`
      SELECT
        COUNT(*) AS count,
        COALESCE(SUM(price), 0) AS "revenuePaise"
      FROM bookings
      ${bookingFilter}
    `, bookingParams);

    const violations = [];

    // 1. Total seats equals expected configured show capacity.
    if (totalSeats !== expectedSeats) {
      violations.push(`Expected ${expectedSeats} seats, found ${totalSeats}`);
    }

    // 2. Number of SOLD seats equals number of bookings.
    if (sold !== bookingRow.count) {
      violations.push(`SOLD seats (${sold}) does not equal bookings (${bookingRow.count})`);
    }

    // 3. No (show_id, seat_id) has more than one booking.
    const { rows: dupBookings } = await client.query(`
      SELECT show_id, seat_id, COUNT(*) AS cnt
      FROM bookings
      ${bookingFilter}
      GROUP BY show_id, seat_id
      HAVING COUNT(*) > 1
    `, bookingParams);
    if (dupBookings.length > 0) {
      violations.push(
        `Seat(s) have multiple bookings: ${dupBookings.map((r) => `${r.show_id}:${r.seat_id}`).join(', ')}`
      );
    }

    // 4. Every booking's seat is SOLD, matches show_id, and belongs to a PAID hold with a booking_reference.
    const { rows: badBookings } = await client.query(`
      SELECT b.id AS booking_id
      FROM bookings b
      LEFT JOIN seats s ON s.show_id = b.show_id AND s.id = b.seat_id
      LEFT JOIN holds h ON h.id = b.hold_id AND h.show_id = b.show_id
      WHERE ${showId ? 'b.show_id = $1 AND ' : ''}
        (s.id IS NULL OR s.status != 'SOLD' OR h.id IS NULL OR h.status != 'PAID'
         OR h.booking_reference IS NULL OR b.ticket_code IS NULL)
    `, bookingParams);
    if (badBookings.length > 0) {
      violations.push(
        `Booking(s) inconsistent with seat/hold state: ${badBookings.map((r) => r.booking_id).join(', ')}`
      );
    }

    // 5. Every HELD seat belongs to exactly one ACTIVE hold in the same show.
    const { rows: badHeldSeats } = await client.query(`
      SELECT s.show_id, s.id AS seat_id
      FROM seats s
      LEFT JOIN holds h ON h.id = s.hold_id AND h.show_id = s.show_id
      LEFT JOIN hold_seats hs ON hs.hold_id = s.hold_id AND hs.show_id = s.show_id AND hs.seat_id = s.id
      WHERE ${showId ? 's.show_id = $1 AND ' : ''}
        s.status = 'HELD'
        AND (s.hold_id IS NULL OR h.id IS NULL OR h.status != 'ACTIVE' OR hs.hold_id IS NULL)
    `, bookingParams);
    if (badHeldSeats.length > 0) {
      violations.push(
        `HELD seat(s) missing valid ACTIVE hold link: ${badHeldSeats.map((r) => `${r.show_id}:${r.seat_id}`).join(', ')}`
      );
    }

    // 6. No (show_id, seat_id) appears in two ACTIVE unexpired holds.
    const { rows: multiActiveSeats } = await client.query(`
      SELECT hs.show_id, hs.seat_id, COUNT(*) AS cnt
      FROM hold_seats hs
      JOIN holds h ON h.id = hs.hold_id AND h.show_id = hs.show_id
      WHERE h.status = 'ACTIVE' AND h.expires_at > $1
      ${showId ? 'AND hs.show_id = $2' : ''}
      GROUP BY hs.show_id, hs.seat_id
      HAVING COUNT(*) > 1
    `, params);
    if (multiActiveSeats.length > 0) {
      violations.push(
        `Seat(s) appear in multiple ACTIVE holds: ${multiActiveSeats.map((r) => `${r.show_id}:${r.seat_id}`).join(', ')}`
      );
    }

    // 7. Every hold_seats row of an ACTIVE unexpired hold points to a HELD seat in the same show.
    const { rows: brokenActiveRows } = await client.query(`
      SELECT hs.hold_id, hs.show_id, hs.seat_id
      FROM hold_seats hs
      JOIN holds h ON h.id = hs.hold_id AND h.show_id = hs.show_id
      LEFT JOIN seats s ON s.show_id = hs.show_id AND s.id = hs.seat_id
      WHERE h.status = 'ACTIVE' AND h.expires_at > $1
        ${showId ? 'AND hs.show_id = $2' : ''}
        AND (s.id IS NULL OR s.status != 'HELD' OR s.hold_id IS DISTINCT FROM hs.hold_id)
    `, params);
    if (brokenActiveRows.length > 0) {
      violations.push(
        `ACTIVE hold_seats row(s) inconsistent with seat state: ${brokenActiveRows
          .map((r) => `${r.hold_id}:${r.show_id}:${r.seat_id}`)
          .join(', ')}`
      );
    }

    const stats = {
      ok: violations.length === 0,
      showId: showId || null,
      serverTime: now,
      seats: {
        total: totalSeats,
        available,
        held,
        sold,
        blocked,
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

async function getStats(showId = null) {
  const { stats } = await readIntegrity(showId);
  return stats;
}

module.exports = { getStats, readIntegrity };
