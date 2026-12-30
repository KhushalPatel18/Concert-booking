const express = require('express');
const { subscribe } = require('../services/events');

const router = express.Router();

router.get('/', (req, res) => {
  subscribe(req, res);
});

module.exports = router;
