const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { getStats } = require('../services/stats');

const router = express.Router();

router.get('/', asyncRoute(async (req, res) => {
  const showId = typeof req.query.showId === 'string' && req.query.showId.trim()
    ? req.query.showId.trim()
    : null;
  const stats = await getStats(showId);
  if (!stats.ok && req.user?.role !== 'admin') {
    stats.violations = ['Integrity check failed'];
  }
  res.status(200).json(stats);
}));

module.exports = router;
