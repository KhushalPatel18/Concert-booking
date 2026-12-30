const express = require('express');
const { requireUser } = require('../middleware/user');
const { getBookingsForUser } = require('../services/bookings');

const router = express.Router();

router.get('/mine', requireUser, (req, res) => {
  const bookings = getBookingsForUser(req.userId);
  return res.status(200).json({ bookings });
});

module.exports = router;
