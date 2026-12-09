const crypto = require('crypto');

/**
 * Synchronous mock payment processor.
 *
 * Note: In a real system, external payment gateway network I/O must NOT run
 * inside a SQLite write transaction (holding the write lock across network
 * calls stalls all writers and risks split-brain on timeout). A real gateway
 * requires a two-phase flow (reserve/mark intent -> charge externally ->
 * finalize booking). Because this mock is purely synchronous and in-memory,
 * running it inside the IMMEDIATE transaction is safe here.
 */
function processMockPayment({ simulateFail = false }) {
  if (simulateFail) {
    return {
      ok: false,
      reference: null,
    };
  }

  return {
    ok: true,
    reference: `pay_${crypto.randomUUID()}`,
  };
}

module.exports = { processMockPayment };
