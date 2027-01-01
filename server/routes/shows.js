const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { requireUser, requireCsrf } = require('../middleware/user');
const { getShowById } = require('../services/concerts');
const { listSeatsWithETag, suggestSeats } = require('../services/seats');
const { bumpVersion } = require('../services/events');
const { runIdempotent } = require('../services/idempotency');
const { validateHoldInput, createHoldInTx } = require('../services/holds');

const router = express.Router();

router.get('/:showId', asyncRoute(async (req, res) => {
  const show = await getShowById(req.params.showId);
  return res.status(200).json({ show });
}));

router.get('/:showId/seats', asyncRoute(async (req, res) => {
  const { serverTime, showId, show, seats, etag } = await listSeatsWithETag(req.userId, req.params.showId, req.get('If-None-Match'));
  res.set('ETag', etag);
  res.vary('Cookie');
  res.set('Cache-Control', 'private, no-store');

  const ifNoneMatch = req.get('If-None-Match');
  if (ifNoneMatch) {
    const candidates = ifNoneMatch.split(',').map((tag) => tag.trim().replace(/^W\//, ''));
    if (candidates.includes(etag) || candidates.includes('*')) {
      return res.status(304).end();
    }
  }

  return res.status(200).json({ serverTime, showId, show, seats });
}));

router.get('/:showId/seats/suggest', asyncRoute(async (req, res) => {
  const suggestion = await suggestSeats(req.query.count, req.params.showId);
  return res.status(200).json(suggestion);
}));

router.post('/:showId/holds', requireUser, requireCsrf, asyncRoute(async (req, res) => {
  const result = await runIdempotent(
    req,
    (client) => createHoldInTx(client, req.userId, req.body.seatIds, req.params.showId),
    { validate: (r) => validateHoldInput(r.body, req.params.showId) }
  );
  if (result.changed) bumpVersion(result.showId);
  if (result.replay) res.set('Idempotent-Replay', 'true');
  return res.status(result.status).json(result.body);
}));

module.exports = router;
