const db = require('../db');

const listSeatsStmt = db.prepare(`
  SELECT
    s.id,
    s.row_label,
    s.number,
    s.price,
    s.status AS seat_status,
    s.hold_id,
    h.user_id AS hold_user_id,
    h.status AS hold_status,
    h.expires_at AS hold_expires_at
  FROM seats s
  LEFT JOIN holds h ON h.id = s.hold_id
  ORDER BY s.row_label ASC, s.number ASC
`);

/**
 * Returns all seats ordered by row then number.
 * Invariant: expired holds (expires_at <= now) count as AVAILABLE immediately,
 * even before the background sweeper updates the database rows.
 */
function listSeats(userId = null) {
  const now = Date.now();
  const rows = listSeatsStmt.all();

  const seats = rows.map((row) => {
    let status = 'AVAILABLE';
    if (row.seat_status === 'SOLD') {
      status = 'SOLD';
    } else if (
      row.seat_status === 'HELD' &&
      row.hold_status === 'ACTIVE' &&
      row.hold_expires_at > now
    ) {
      status = 'HELD';
    }

    const mine = Boolean(
      status === 'HELD' && userId && row.hold_user_id === userId
    );

    const seat = {
      id: row.id,
      row: row.row_label,
      number: row.number,
      pricePaise: row.price,
      status,
      mine,
    };

    // Only expose hold details for seats actively held by the requesting user.
    if (mine) {
      seat.holdId = row.hold_id;
      seat.expiresAt = row.hold_expires_at;
    }

    return seat;
  });

  return {
    serverTime: now,
    seats,
  };
}

module.exports = { listSeats };
