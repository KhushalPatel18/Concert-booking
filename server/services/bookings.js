const { pool } = require('../db');

/** Paid bookings grouped by hold, newest first. */
async function getBookingsForUser(userId) {
  const { rows } = await pool.query(`
    SELECT b.hold_id, b.seat_id, b.price, b.created_at, h.total AS hold_total,
           h.payment_reference, s.row_label, s.number
    FROM bookings b
    JOIN holds h ON h.id = b.hold_id
    JOIN seats s ON s.id = b.seat_id
    WHERE b.user_id = $1
    ORDER BY b.created_at DESC, s.row_label, s.number
  `, [userId]);
  const grouped = new Map();

  for (const row of rows) {
    let group = grouped.get(row.hold_id);
    if (!group) {
      group = {
        holdId: row.hold_id,
        seatIds: [],
        seats: [],
        totalPaise: row.hold_total,
        paymentReference: row.payment_reference,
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
