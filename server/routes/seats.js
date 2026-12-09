const express = require('express');
const { optionalUser } = require('../middleware/user');
const { listSeats } = require('../services/seats');

const router = express.Router();

router.get('/', optionalUser, (req, res) => {
  const result = listSeats(req.userId);
  res.status(200).json(result);
});

module.exports = router;
