const { pool } = require('../db');
const { AppError } = require('../errors');

function mapGroupedBookings(rows) {
  const grouped = new Map();

  for (const row of rows) {
    let group = grouped.get(row.hold_id);
    if (!group) {
      group = {
        holdId: row.hold_id,
        showId: row.show_id,
        bookingReference: row.booking_reference,
        paymentReference: row.payment_reference,
        paymentStatus: 'PAID',
        simulatedPayment: true,
        totalPaise: row.hold_total,
        createdAt: row.created_at,
        event: {
          id: row.event_id,
          slug: row.event_slug,
          title: row.event_title,
          artist: row.event_artist,
          genre: row.event_genre,
          posterUrl: row.event_poster_url,
          status: row.event_status,
        },
        show: {
          id: row.show_id,
          label: row.show_label,
          startsAt: new Date(row.show_starts_at).toISOString(),
          status: row.show_status,
          venue: {
            id: row.venue_id,
            name: row.venue_name,
            city: row.venue_city,
            address: row.venue_address,
          },
        },
        seatIds: [],
        seats: [],
      };
      grouped.set(row.hold_id, group);
    }

    group.seatIds.push(row.seat_id);
    group.seats.push({
      id: row.seat_id,
      row: row.row_label,
      number: row.number,
      pricePaise: row.price,
      tierName: row.tier_name,
      ticketId: row.booking_id,
      ticketCode: row.ticket_code,
    });
  }

  return Array.from(grouped.values());
}

const bookingSelectSQL = `
  SELECT
    b.id AS booking_id,
    b.hold_id,
    b.show_id,
    b.seat_id,
    b.ticket_code,
    b.price,
    b.created_at,
    h.total AS hold_total,
    h.payment_reference,
    h.booking_reference,
    s.row_label,
    s.number,
    pt.name AS tier_name,
    sh.label AS show_label,
    sh.starts_at AS show_starts_at,
    sh.status AS show_status,
    e.id AS event_id,
    e.slug AS event_slug,
    e.title AS event_title,
    e.artist AS event_artist,
    e.genre AS event_genre,
    e.poster_url AS event_poster_url,
    e.status AS event_status,
    v.id AS venue_id,
    v.name AS venue_name,
    v.city AS venue_city,
    v.address AS venue_address
  FROM bookings b
  JOIN holds h ON h.id = b.hold_id AND h.show_id = b.show_id
  JOIN seats s ON s.show_id = b.show_id AND s.id = b.seat_id
  JOIN pricing_tiers pt ON pt.id = s.tier_id AND pt.show_id = s.show_id
  JOIN shows sh ON sh.id = b.show_id
  JOIN events e ON e.id = sh.event_id
  JOIN venues v ON v.id = sh.venue_id
`;

/** Paid bookings grouped by hold, newest first. Strictly scoped to the authenticated user. */
async function getBookingsForUser(userId) {
  const { rows } = await pool.query(`
    ${bookingSelectSQL}
    WHERE b.user_id = $1
    ORDER BY b.created_at DESC, s.row_label ASC, s.number ASC
  `, [userId]);
  return mapGroupedBookings(rows);
}

/** Single booking receipt for the authenticated owner; rejects cross-account reads with 403. */
async function getBookingByHoldForUser(userId, holdId) {
  const { rows: [hold] } = await pool.query(
    'SELECT id, user_id, status FROM holds WHERE id = $1',
    [holdId]
  );
  if (!hold || hold.status !== 'PAID') {
    throw new AppError(404, 'NOT_FOUND', 'Booking not found');
  }
  if (hold.user_id !== userId) {
    throw new AppError(403, 'NOT_HOLD_OWNER', 'Booking belongs to another user');
  }
  const { rows } = await pool.query(`
    ${bookingSelectSQL}
    WHERE b.user_id = $1 AND b.hold_id = $2
    ORDER BY s.row_label ASC, s.number ASC
  `, [userId, holdId]);
  if (!rows.length) {
    throw new AppError(404, 'NOT_FOUND', 'Booking not found');
  }
  return mapGroupedBookings(rows)[0];
}

module.exports = { getBookingsForUser, getBookingByHoldForUser };
