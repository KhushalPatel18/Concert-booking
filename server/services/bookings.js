const db = require('../db');

const userBookingsStmt = db.prepare(`
  SELECT
    b.id AS booking_id,
    b.hold_id,
    b.seat_id,
    b.price,
    b.created_at,
    h.total AS hold_total,
    s.row_label,
    s.number
  FROM bookings b
  JOIN holds h ON h.id = b.hold_id
  JOIN seats s ON s.id = b.seat_id
  WHERE b.user_id = ?
  ORDER BY b.created_at DESC, s.row_label ASC, s.number ASC
`);

const userPayIdempotencyStmt = db.prepare(`
  SELECT response_json
  FROM idempotency_keys
  WHERE user_id = ? AND status_code = 200
`);

function getPaymentReferencesByHold(userId) {
  const refs = new Map();
  const rows = userPayIdempotencyStmt.all(userId);
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.response_json);
      if (parsed && parsed.holdId && parsed.paymentReference) {
        refs.set(parsed.holdId, parsed.paymentReference);
      }
    } catch {
      // Ignore malformed historical entries.
    }
  }
  return refs;
}

/**
 * Returns paid bookings for a user grouped by hold, ordered newest first.
 */
function getBookingsForUser(userId) {
  const rows = userBookingsStmt.all(userId);
  if (rows.length === 0) {
    return [];
  }

  const refsByHold = getPaymentReferencesByHold(userId);
  const grouped = new Map();

  for (const row of rows) {
    let group = grouped.get(row.hold_id);
    if (!group) {
      group = {
        holdId: row.hold_id,
        seatIds: [],
        seats: [],
        totalPaise: row.hold_total,
        paymentReference:
          refsByHold.get(row.hold_id) || `ref_${row.hold_id.slice(5, 17)}`,
        createdAt: row.created_at,
      };
      grouped.set(row.hold_id, group);
    }

    group.seatIds.push(row.seat_id);
    group.seats.push({
      id: row.seat_id,
      row: row.row_label,
      number: row.number,
      pricePaise: row.price,
    });
  }

  return Array.from(grouped.values());
}

module.exports = { getBookingsForUser };
