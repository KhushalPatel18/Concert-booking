const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { DEFAULT_SHOW_ID } = require('../constants');
const { listSeatsWithETag, suggestSeats } = require('../services/seats');

const router = express.Router();

router.get('/', asyncRoute(async (req, res) => {
  const requestedShowId = typeof req.query.showId === 'string' && req.query.showId.trim()
    ? req.query.showId.trim()
    : DEFAULT_SHOW_ID;
  const { serverTime, showId, show, seats, etag } = await listSeatsWithETag(req.userId, requestedShowId, req.get('If-None-Match'));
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

router.get('/suggest', asyncRoute(async (req, res) => {
  const requestedShowId = typeof req.query.showId === 'string' && req.query.showId.trim()
    ? req.query.showId.trim()
    : DEFAULT_SHOW_ID;
  const suggestion = await suggestSeats(req.query.count, requestedShowId);
  return res.status(200).json(suggestion);
}));

module.exports = router;
