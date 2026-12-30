const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { assertPublicShowExists } = require('../services/concerts');
const { subscribe } = require('../services/events');

const router = express.Router();

router.get('/', asyncRoute(async (req, res) => {
  const showId = typeof req.query.showId === 'string' && req.query.showId.trim()
    ? req.query.showId.trim()
    : null;
  if (showId) {
    await assertPublicShowExists(showId);
  }
  subscribe(req, res, showId);
}));

module.exports = router;
