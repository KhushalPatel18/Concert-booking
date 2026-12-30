const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { listPublicVenues } = require('../services/concerts');

const router = express.Router();

router.get('/', asyncRoute(async (req, res) => {
  const venues = await listPublicVenues();
  return res.status(200).json({ venues });
}));

module.exports = router;
