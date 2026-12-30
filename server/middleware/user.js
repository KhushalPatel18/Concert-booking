const crypto = require('node:crypto');
const { parse } = require('cookie');
const { PRODUCTION, SESSION_TTL_SECONDS } = require('../config');
const { findSession } = require('../services/auth');
const { AppError } = require('../errors');

if (PRODUCTION && Buffer.byteLength(process.env.SESSION_SECRET || '') < 32) {
  throw new Error('Set a random SESSION_SECRET of at least 32 bytes in production.');
}
const secret = process.env.SESSION_SECRET || crypto.randomBytes(32);
const cookieName = PRODUCTION ? '__Host-concert' : 'concert';
const cookieOptions = { path: '/', httpOnly: true, sameSite: 'lax', secure: PRODUCTION };

function csrfToken(token) {
  return crypto.createHmac('sha256', secret).update(token).digest('base64url');
}

async function readSession(req, res, next) {
  try {
    const value = parse(req.headers.cookie || '')[cookieName];
    const token = /^[gs]\.[\w-]{43}$/.test(value || '') ? value : null;
    req.user = token?.startsWith('s.') ? await findSession(token) : null;
    req.userId = req.user?.id || null;
    req.sessionToken = token;
    next();
  } catch (err) {
    next(err);
  }
}

function sendSession(res, user, token, previousToken) {
  // Guests need a browser-bound CSRF token for signup and login, but no DB row.
  if (!token || (!user && !token.startsWith('g.'))) {
    token = 'g.' + crypto.randomBytes(32).toString('base64url');
  }
  if (token !== previousToken) {
    res.cookie(cookieName, token, {
      ...cookieOptions,
      maxAge: user ? SESSION_TTL_SECONDS * 1000 : 3600000,
    });
  }
  return res.json({ user, csrfToken: csrfToken(token) });
}

function clearSession(res) {
  res.clearCookie(cookieName, cookieOptions);
  return res.status(204).end();
}

function requireCsrf(req, res, next) {
  const actual = Buffer.from(req.get('X-CSRF-Token') || '');
  const expected = Buffer.from(csrfToken(req.sessionToken || ''));
  if (!req.sessionToken || req.get('Sec-Fetch-Site') === 'cross-site' ||
      actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return next(new AppError(403, 'INVALID_CSRF', 'Session changed. Refresh and try again.'));
  }
  next();
}

function requireUser(req, res, next) {
  if (!req.user) return next(new AppError(401, 'AUTH_REQUIRED', 'Log in to continue.'));
  next();
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') {
    return next(new AppError(403, 'ADMIN_REQUIRED', 'Administrator access required.'));
  }
  next();
}

module.exports = { readSession, requireUser, requireAdmin, requireCsrf, sendSession, clearSession };
