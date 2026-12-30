const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { requireUser } = require('../middleware/user');
const { getBookingsForUser } = require('../services/bookings');

const router = express.Router();

router.get('/mine', requireUser, asyncRoute(async (req, res) => {
  const bookings = await getBookingsForUser(req.userId);
  return res.status(200).json({ bookings });
}));

module.exports = router;
