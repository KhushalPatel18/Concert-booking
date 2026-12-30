const express = require('express');
const { resetAllSeats } = require('../services/reset');

const router = express.Router();

router.post('/', (req, res) => {
  const result = resetAllSeats();
  return res.status(200).json(result);
});

module.exports = router;
