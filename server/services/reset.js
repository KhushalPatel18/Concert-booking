const { transaction } = require('../db');
const { bumpVersion } = require('./events');

async function resetAllSeats() {
  const seats = await transaction(async (client) => {
    await client.query('DELETE FROM bookings');
    await client.query('DELETE FROM hold_seats');
    const { rowCount } = await client.query(`
      UPDATE seats SET status = 'AVAILABLE', hold_id = NULL, hold_expires_at = NULL
    `);
    await client.query('DELETE FROM holds');
    await client.query('DELETE FROM idempotency_keys');
    return rowCount;
  }, { reset: true });

  bumpVersion();
  return { ok: true, seats };
}

module.exports = { resetAllSeats };
