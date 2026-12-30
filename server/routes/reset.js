const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { resetAllSeats } = require('../services/reset');

const router = express.Router();

router.post('/', asyncRoute(async (req, res) => {
  const result = await resetAllSeats();
  return res.status(200).json(result);
}));

module.exports = router;
