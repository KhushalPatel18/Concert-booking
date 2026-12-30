const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { optionalUser } = require('../middleware/user');
const { listSeatsWithETag, suggestSeats } = require('../services/seats');

const router = express.Router();

router.get('/', optionalUser, asyncRoute(async (req, res) => {
  const { serverTime, seats, etag } = await listSeatsWithETag(req.userId);
  res.set('ETag', etag);
  res.set('Vary', 'X-User-Id');

  const ifNoneMatch = req.get('If-None-Match');
  if (ifNoneMatch) {
    const candidates = ifNoneMatch.split(',').map((tag) => tag.trim().replace(/^W\//, ''));
    if (candidates.includes(etag) || candidates.includes('*')) {
      return res.status(304).end();
    }
  }

  return res.status(200).json({ serverTime, seats });
}));

router.get('/suggest', asyncRoute(async (req, res) => {
  const suggestion = await suggestSeats(req.query.count);
  return res.status(200).json(suggestion);
}));

module.exports = router;
