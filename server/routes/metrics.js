const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { getMetrics } = require('../services/metrics');

const { requireUser, requireAdmin } = require('../middleware/user');
const router = express.Router();

router.get('/', requireUser, requireAdmin, asyncRoute(async (req, res) => {
  return res.status(200).json(await getMetrics());
}));

module.exports = router;
