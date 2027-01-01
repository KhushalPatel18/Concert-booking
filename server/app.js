const express = require('express');
const config = require('./config');
const { DEFAULT_SHOW_ID } = require('./constants');
const { pool } = require('./db');
const asyncRoute = require('./middleware/asyncRoute');
const { formatError } = require('./errors');
const concertsRouter = require('./routes/concerts');
const venuesRouter = require('./routes/venues');
const showsRouter = require('./routes/shows');
const seatsRouter = require('./routes/seats');
const holdsRouter = require('./routes/holds');
const statsRouter = require('./routes/stats');
const eventsRouter = require('./routes/events');
const bookingsRouter = require('./routes/bookings');
const metricsRouter = require('./routes/metrics');
const authRouter = require('./routes/auth');
const adminRouter = require('./routes/admin');
const { assertPublicShowExists } = require('./services/concerts');
const { readSession } = require('./middleware/user');
const { subscribe } = require('./services/events');
const { limitIp, limitUser } = require('./middleware/rateLimit');
const { metricsMiddleware } = require('./services/metrics');

const app = express();

if (!config.SERVERLESS && config.TRUST_PROXY_HOPS > 0) app.set('trust proxy', config.TRUST_PROXY_HOPS);

// Never cache dynamic API responses, track metrics, and apply rate limits.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vercel-CDN-Cache-Control', 'no-store');
  res.set('X-Seat-Updates', config.SERVERLESS ? 'poll' : 'sse');
  next();
});
app.use('/api', metricsMiddleware);
app.use('/api', limitIp);
app.use(express.json({ limit: '32kb' }));

// Liveness endpoint used by health checks and the client dev proxy smoke test.
app.get('/api/health', asyncRoute(async (req, res) => {
  const [{ rows: [seatCounts] }, { rows: [catalogCounts] }] = await Promise.all([
    pool.query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE show_id = $1)::int AS default_show_total
      FROM seats
    `, [DEFAULT_SHOW_ID]),
    pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM events) AS events,
        (SELECT COUNT(*)::int FROM shows) AS shows
    `),
  ]);
  res.status(200).json({
    ok: true,
    service: 'seat-booking',
    time: new Date().toISOString(),
    seats: seatCounts.total,
    defaultShowSeats: seatCounts.default_show_total,
    events: catalogCounts.events,
    shows: catalogCounts.shows,
    dbPath: 'postgresql',
    holdTtlSeconds: config.HOLD_TTL_SECONDS,
  });
}));

// Event streams carry no user or seat data and avoid unnecessary session lookups.
app.use('/api/events', eventsRouter);
app.get('/api/shows/:showId/events', asyncRoute(async (req, res) => {
  await assertPublicShowExists(req.params.showId);
  subscribe(req, res, req.params.showId);
}));

app.use('/api', readSession, limitUser);
app.use('/api/auth', authRouter);
app.use('/api/concerts', concertsRouter);
app.use('/api/venues', venuesRouter);
app.use('/api/shows', showsRouter);
app.use('/api/seats', seatsRouter);
app.use('/api/holds', holdsRouter);
app.use('/api/stats', statsRouter);
app.use('/api/bookings', bookingsRouter);
app.use('/api/metrics', metricsRouter);
app.use('/api/admin', adminRouter);

if (!config.SERVERLESS && process.env.NODE_ENV === 'test' && process.env.ENABLE_TEST_RESET === 'true' &&
    process.env.DATABASE_URL === process.env.TEST_DATABASE_URL &&
    /^-c search_path=concert_[0-9a-f]{32}$/.test(process.env.PGOPTIONS || '')) {
  const target = config.databaseConfig(process.env.DATABASE_URL);
  if (['localhost', '127.0.0.1', '::1'].includes(target.host) && target.database.endsWith('_test')) {
    app.use('/api/reset', require('./routes/reset'));
  }
}

// JSON 404 handler scoped to /api/* so unknown API routes never return HTML.
app.use('/api', (req, res) => {
  res.status(404).json(
    formatError('NOT_FOUND', `Route not found: ${req.method} ${req.originalUrl}`)
  );
});

app.use((err, req, res, _next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json(
      formatError('VALIDATION_ERROR', 'Invalid JSON request body')
    );
  }

  const status = err.status || err.statusCode || 500;
  const code = status >= 500 ? 'INTERNAL_ERROR' : err.code || 'VALIDATION_ERROR';
  const message =
    status >= 500 ? 'An unexpected internal error occurred' : err.message || 'Request failed';

  if (status >= 500) {
    console.error('Request failed', err.name, err.code || status);
  }

  return res.status(status).json(formatError(code, message, err.details));
});

module.exports = app;
