const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { getStats } = require('../services/stats');

const router = express.Router();

router.get('/', asyncRoute(async (req, res) => {
  const stats = await getStats();
  res.status(200).json(stats);
}));

module.exports = router;
