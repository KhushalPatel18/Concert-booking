const config = require('../config');
const db = require('../db');
const { bumpVersion } = require('./events');

const findExpiredHoldsStmt = db.prepare(`
  SELECT id
  FROM holds
  WHERE status = 'ACTIVE' AND expires_at <= ?
`);

const markHoldExpiredStmt = db.prepare(`
  UPDATE holds
  SET status = 'EXPIRED'
  WHERE id = ? AND status = 'ACTIVE' AND expires_at <= ?
`);

const releaseSeatsForHoldStmt = db.prepare(`
  UPDATE seats
  SET status = 'AVAILABLE', hold_id = NULL, hold_expires_at = NULL
  WHERE hold_id = ? AND status = 'HELD'
`);

let intervalHandle = null;

/**
 * Expires all ACTIVE holds past server time and returns their HELD seats to AVAILABLE.
 * Never touches SOLD seats. Runs inside a single IMMEDIATE transaction.
 */
function sweepOnce() {
  const now = Date.now();
  const tx = db.transaction(() => {
    const expiredHolds = findExpiredHoldsStmt.all(now);
    if (expiredHolds.length === 0) {
      return 0;
    }

    for (const hold of expiredHolds) {
      markHoldExpiredStmt.run(hold.id, now);
      releaseSeatsForHoldStmt.run(hold.id);
    }

    return expiredHolds.length;
  });

  const released = tx.immediate();
  if (released > 0) {
    bumpVersion();
  }
  return released;
}

function startSweeper(intervalMs = config.SWEEP_INTERVAL_SECONDS * 1000) {
  if (intervalHandle !== null) {
    return intervalHandle;
  }

  intervalHandle = setInterval(() => {
    try {
      const releasedCount = sweepOnce();
      if (releasedCount > 0) {
        console.log(`Sweeper released ${releasedCount} expired hold(s)`);
      }
    } catch (err) {
      console.error('Expiry sweeper error:', err);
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
