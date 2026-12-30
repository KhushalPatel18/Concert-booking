const express = require('express');
const { requireUser } = require('../middleware/user');
const { runIdempotent } = require('../services/idempotency');
const { bumpVersion } = require('../services/events');
const {
  validateHoldInput,
  validatePayInput,
  createHoldInTx,
  payHoldInTx,
  releaseHoldInTx,
} = require('../services/holds');

const router = express.Router();

function sendIdempotentResult(res, result) {
  if (result.replay) {
    res.set('Idempotent-Replay', 'true');
  }
  return res.status(result.status).json(result.body);
}

router.post('/', requireUser, (req, res) => {
  const result = runIdempotent(
    req,
    () => createHoldInTx(req.userId, req.body.seatIds),
    { validate: (r) => validateHoldInput(r.body) }
  );
  if (!result.replay && result.status === 201) {
    bumpVersion();
  }
  return sendIdempotentResult(res, result);
});

router.post('/:id/pay', requireUser, (req, res) => {
  const result = runIdempotent(
    req,
    () => {
      const simulateFail = Boolean(req.body && req.body.simulate === 'fail');
      return payHoldInTx(req.userId, req.params.id, simulateFail);
    },
    { validate: (r) => validatePayInput(r.body) }
  );
  if (!result.replay && (result.status === 200 || result.status === 410)) {
    bumpVersion();
  }
  return sendIdempotentResult(res, result);
});

router.delete('/:id', requireUser, (req, res) => {
  const result = runIdempotent(req, () => releaseHoldInTx(req.userId, req.params.id));
  if (!result.replay && result.status === 200) {
    bumpVersion();
  }
  return sendIdempotentResult(res, result);
});

module.exports = router;
