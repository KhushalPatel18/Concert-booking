const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { listConcerts, getConcertByIdOrSlug } = require('../services/concerts');

const router = express.Router();

router.get('/', asyncRoute(async (req, res) => {
  const data = await listConcerts({
    q: req.query.q,
    city: req.query.city,
    genre: req.query.genre,
    date: req.query.date,
    featured: req.query.featured,
  });
  return res.status(200).json(data);
}));

router.get('/:idOrSlug', asyncRoute(async (req, res) => {
  const concert = await getConcertByIdOrSlug(req.params.idOrSlug);
  return res.status(200).json({ concert });
}));

module.exports = router;
