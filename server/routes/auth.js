const express = require('express');
const asyncRoute = require('../middleware/asyncRoute');
const { requireUser, requireCsrf, sendSession, clearSession } = require('../middleware/user');
const { limitAuth } = require('../middleware/rateLimit');
const { signup, login, logout } = require('../services/auth');

const router = express.Router();

router.get('/me', (req, res) => sendSession(res, req.user, req.sessionToken, req.sessionToken));

router.post('/signup', limitAuth, requireCsrf, asyncRoute(async (req, res) => {
  const user = await signup(req.body);
  res.status(201).json({ user });
}));

router.post('/login', limitAuth, requireCsrf, asyncRoute(async (req, res) => {
  const { user, token } = await login(req.body, req.sessionToken);
  sendSession(res, user, token);
}));

router.post('/logout', requireUser, requireCsrf, asyncRoute(async (req, res) => {
  await logout(req.sessionToken);
  clearSession(res);
}));

module.exports = router;
