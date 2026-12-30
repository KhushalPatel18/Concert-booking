const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { requireUser, requireAdmin, requireCsrf } = require('../middleware/user');
const admin = require('../services/admin');

const router = express.Router();

// Enforce authenticated admin role on every endpoint in this router.
router.use(requireUser, requireAdmin);

router.get('/overview', asyncRoute(async (req, res) => {
  res.status(200).json(await admin.getOverview());
}));

router.get('/concerts', asyncRoute(async (req, res) => {
  res.status(200).json({ concerts: await admin.listAdminConcerts() });
}));

router.post('/concerts', requireCsrf, asyncRoute(async (req, res) => {
  const concert = await admin.createConcert(req.body);
  res.status(201).json({ concert });
}));

router.patch('/concerts/:id', requireCsrf, asyncRoute(async (req, res) => {
  const concert = await admin.updateConcert(req.params.id, req.body);
  res.status(200).json({ concert });
}));

router.get('/venues', asyncRoute(async (req, res) => {
  res.status(200).json({ venues: await admin.listAdminVenues() });
}));

router.post('/venues', requireCsrf, asyncRoute(async (req, res) => {
  const venue = await admin.createVenue(req.body);
  res.status(201).json({ venue });
}));

router.patch('/venues/:id', requireCsrf, asyncRoute(async (req, res) => {
  const venue = await admin.updateVenue(req.params.id, req.body);
  res.status(200).json({ venue });
}));

router.get('/shows', asyncRoute(async (req, res) => {
  const shows = await admin.listAdminShows({ eventId: req.query.eventId, status: req.query.status });
  res.status(200).json({ shows });
}));

router.post('/shows', requireCsrf, asyncRoute(async (req, res) => {
  const show = await admin.createShow(req.body);
  res.status(201).json({ show });
}));

router.patch('/shows/:id', requireCsrf, asyncRoute(async (req, res) => {
  const show = await admin.updateShow(req.params.id, req.body);
  res.status(200).json({ show });
}));

router.patch('/shows/:id/tiers/:tierId', requireCsrf, asyncRoute(async (req, res) => {
  const result = await admin.updatePricingTier(req.params.id, req.params.tierId, req.body);
  res.status(200).json(result);
}));

router.post('/shows/:id/seats/update', requireCsrf, asyncRoute(async (req, res) => {
  const result = await admin.updateShowSeats(req.params.id, req.body);
  res.status(200).json(result);
}));

router.get('/shows/:showId/inventory', asyncRoute(async (req, res) => {
  const inventory = await admin.getShowInventory(req.params.showId);
  res.status(200).json(inventory);
}));

router.get('/bookings', asyncRoute(async (req, res) => {
  const result = await admin.listAdminBookings({
    q: req.query.q,
    showId: req.query.showId,
    eventId: req.query.eventId,
    status: req.query.status,
    page: req.query.page,
    pageSize: req.query.pageSize,
  });
  res.status(200).json(result);
}));

module.exports = router;
