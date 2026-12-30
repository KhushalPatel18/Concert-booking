const crypto = require('crypto');

// Purely local mock. External gateway I/O must happen outside the transaction
// using a payment intent and a separate confirmation step.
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
