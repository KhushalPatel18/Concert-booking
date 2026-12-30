const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { getMetrics } = require('../services/metrics');

const router = express.Router();

router.get('/', asyncRoute(async (req, res) => {
  return res.status(200).json(await getMetrics());
}));

module.exports = router;
