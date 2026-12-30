const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { requireUser, requireCsrf } = require('../middleware/user');
const { runIdempotent } = require('../services/idempotency');
const { bumpVersion } = require('../services/events');
const {
  validateShowId,
  validateHoldInput,
  validatePayInput,
  createHoldInTx,
  payHoldInTx,
  releaseHoldInTx,
} = require('../services/holds');

const router = express.Router();

function sendIdempotentResult(res, result) {
  if (result.changed) bumpVersion(result.showId);
  if (result.replay) {
    res.set('Idempotent-Replay', 'true');
  }
  return res.status(result.status).json(result.body);
}

router.post('/', requireUser, requireCsrf, asyncRoute(async (req, res) => {
  const result = await runIdempotent(
    req,
    (client) => createHoldInTx(client, req.userId, req.body.seatIds, validateShowId(req.body.showId)),
    { validate: (r) => validateHoldInput(r.body) }
  );
  return sendIdempotentResult(res, result);
}));

router.post('/:id/pay', requireUser, requireCsrf, asyncRoute(async (req, res) => {
  const result = await runIdempotent(
    req,
    (client) => {
      const simulateFail = Boolean(req.body && req.body.simulate === 'fail');
      return payHoldInTx(client, req.userId, req.params.id, simulateFail);
    },
    { validate: (r) => validatePayInput(r.body) }
  );
  return sendIdempotentResult(res, result);
}));

router.delete('/:id', requireUser, requireCsrf, asyncRoute(async (req, res) => {
  const result = await runIdempotent(req, (client) =>
    releaseHoldInTx(client, req.userId, req.params.id)
  );
  return sendIdempotentResult(res, result);
}));

module.exports = router;
