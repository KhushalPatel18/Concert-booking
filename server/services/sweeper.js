const config = require('../config');
const db = require('../db');
const { bumpVersion } = require('./events');

const { freeHeldSeats } = require('./holds');

let intervalHandle = null;
let running = false;

async function sweepOnce() {
  const released = await db.transaction(async (client) => {
    await client.query('DELETE FROM sessions WHERE expires_at <= statement_timestamp()');
    const now = await db.nowMs(client);
    const { rows } = await client.query(`
      SELECT id FROM holds WHERE status = 'ACTIVE' AND expires_at <= $1
      ORDER BY id FOR UPDATE SKIP LOCKED
    `, [now]);
    if (!rows.length) return 0;

    const ids = rows.map((row) => row.id);
    await client.query(`
      SELECT id FROM seats WHERE hold_id = ANY($1::text[]) AND status = 'HELD'
      ORDER BY row_label, number FOR UPDATE
    `, [ids]);
    await client.query("UPDATE holds SET status = 'EXPIRED' WHERE id = ANY($1::text[])", [ids]);
    await freeHeldSeats(client, ids);
    return ids.length;
  });
  if (released > 0) bumpVersion();
  return released;
}

function startSweeper(intervalMs = config.SWEEP_INTERVAL_SECONDS * 1000) {
  if (intervalHandle !== null) {
    return intervalHandle;
  }

  intervalHandle = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const releasedCount = await sweepOnce();
      if (releasedCount > 0) {
        console.log(`Sweeper released ${releasedCount} expired hold(s)`);
      }
    } catch (err) {
      console.error('Expiry sweeper error:', err.message);
    } finally {
      running = false;
    }
  }, intervalMs);

  // Allow Node to exit cleanly (e.g. during graceful shutdown or tests).
  intervalHandle.unref();
  return intervalHandle;
}

function stopSweeper() {
  if (intervalHandle !== null) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

module.exports = {
  sweepOnce,
  startSweeper,
  stopSweeper,
};
