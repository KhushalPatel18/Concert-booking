const { transaction } = require('../db');
const { DEFAULT_SHOW_ID } = require('../constants');
const { bumpVersion } = require('./events');

async function resetAllSeats() {
  const result = await transaction(async (client) => {
    await client.query('DELETE FROM bookings');
    await client.query('DELETE FROM hold_seats');
    const { rowCount: totalSeats } = await client.query(`
      UPDATE seats SET status = 'AVAILABLE', hold_id = NULL, hold_expires_at = NULL
    `);
    const { rowCount: defaultShowSeats } = await client.query(
      'SELECT 1 FROM seats WHERE show_id = $1',
      [DEFAULT_SHOW_ID]
    );
    await client.query('DELETE FROM holds');
    await client.query('DELETE FROM idempotency_keys');
    return { totalSeats, defaultShowSeats };
  }, { reset: true });

  bumpVersion();
  return { ok: true, seats: result.totalSeats, defaultShowSeats: result.defaultShowSeats };
}

module.exports = { resetAllSeats };
