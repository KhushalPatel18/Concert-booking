const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { requireUser } = require('../middleware/user');
const { getBookingsForUser, getBookingByHoldForUser } = require('../services/bookings');

const router = express.Router();

router.get('/mine', requireUser, asyncRoute(async (req, res) => {
  const bookings = await getBookingsForUser(req.userId);
  return res.status(200).json({ bookings });
}));

router.get('/mine/:holdId', requireUser, asyncRoute(async (req, res) => {
  const booking = await getBookingByHoldForUser(req.userId, req.params.holdId);
  return res.status(200).json({ booking });
}));

module.exports = router;
