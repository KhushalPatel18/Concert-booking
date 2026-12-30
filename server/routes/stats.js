const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { getStats } = require('../services/stats');

const router = express.Router();

router.get('/', asyncRoute(async (req, res) => {
  const stats = await getStats();
  if (!stats.ok && req.user?.role !== 'admin') {
    stats.violations = ['Integrity check failed'];
  }
  res.status(200).json(stats);
}));

module.exports = router;
