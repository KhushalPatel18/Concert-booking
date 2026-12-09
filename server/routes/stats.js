const express = require('express');
const { getStats } = require('../services/stats');

const router = express.Router();

router.get('/', (req, res) => {
  const stats = getStats();
  res.status(200).json(stats);
});

module.exports = router;
