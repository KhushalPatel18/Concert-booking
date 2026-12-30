const fs = require('fs');
const path = require('path');
const express = require('express');
const config = require('./config');
const { DEFAULT_SHOW_ID } = require('./constants');
const { pool } = require('./db');
const { seed } = require('./seed');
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
const { startSweeper, stopSweeper } = require('./services/sweeper');
const { subscribe, closeAllEvents } = require('./services/events');
const { limitIp, limitUser } = require('./middleware/rateLimit');
const { metricsMiddleware } = require('./services/metrics');

const app = express();
const PORT = config.PORT;
const clientDistDir = path.join(__dirname, '..', 'client', 'dist');
const clientIndexHtml = path.join(clientDistDir, 'index.html');

if (config.TRUST_PROXY_HOPS > 0) app.set('trust proxy', config.TRUST_PROXY_HOPS);
app.use(express.json({ limit: '32kb' }));

// Never cache dynamic API responses, track metrics, and apply rate limits.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
app.use('/api', metricsMiddleware);
app.use('/api', limitIp);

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

if (process.env.NODE_ENV === 'test' && process.env.ENABLE_TEST_RESET === 'true' &&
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

const hasClientBuild = fs.existsSync(clientIndexHtml);
if (hasClientBuild) {
  app.use(
    '/assets',
    express.static(path.join(clientDistDir, 'assets'), {
      maxAge: '1y',
      immutable: true,
    })
  );

  app.use(
    express.static(clientDistDir, {
      index: false,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-store');
        }
      },
    })
  );

  app.get('*', (req, res, next) => {
    if (req.path === '/api' || req.path.startsWith('/api/')) {
      return next();
    }
    res.set('Cache-Control', 'no-store');
    return res.sendFile(clientIndexHtml);
  });
}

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

async function verifySchema() {
  await pool.query('SELECT token_hash FROM sessions LIMIT 0');
  await pool.query('SELECT id FROM events LIMIT 0');
  await pool.query('SELECT id FROM venues LIMIT 0');
  await pool.query('SELECT id FROM shows LIMIT 0');
  await pool.query('SELECT id FROM pricing_tiers LIMIT 0');
  await pool.query('SELECT show_id, booking_reference FROM holds LIMIT 0');
  await pool.query('SELECT ticket_code FROM bookings LIMIT 0');
  await pool.query('SELECT tier_id FROM seats LIMIT 0');
}

function formatStartupError(err) {
  if (err?.code === '42P01' || err?.code === '42703') {
    return `Database schema is missing or outdated (${err.code}). Run "npm run db:migrate" before starting the server.`;
  }
  if (err?.code === '28P01') {
    return 'PostgreSQL authentication failed. Verify the username and password in DATABASE_URL.';
  }
  if (['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN'].includes(err?.code)) {
    return `Could not reach PostgreSQL (${err.code}). Confirm the database is running and DATABASE_URL is reachable.`;
  }
  if (/DATABASE_URL|PostgreSQL URL/i.test(err?.message || '')) {
    return err.message;
  }
  return `Startup failed (${err?.code || err?.name || 'Error'}). Check DATABASE_URL and run "npm run db:migrate".`;
}

async function start() {
  // Refuse to serve a partially migrated database missing Phase 2 or Phase 3 schema.
  await verifySchema();
  await seed();
  startSweeper();
  const host = process.env.NODE_ENV === 'test' ? '127.0.0.1' : '0.0.0.0';
  const server = app.listen(PORT, host, () => {
    console.log(
      `Concert booking server listening on http://${host}:${PORT} (DB: PostgreSQL, HOLD_TTL_SECONDS=${config.HOLD_TTL_SECONDS}, MAX_SEATS_PER_HOLD=${config.MAX_SEATS_PER_HOLD})`
    );
    if (!hasClientBuild) {
      console.log('client/dist not found, run npm run build to serve the UI');
    }
  });

  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down cleanly...`);
    stopSweeper();
    closeAllEvents();

    server.close(async (err) => {
      try {
        await pool.end();
      } catch (dbErr) {
        console.error('Error closing database:', dbErr);
      }
      if (err) {
        console.error('Error closing HTTP server:', err);
        process.exit(1);
      }
      process.exit(0);
    });

    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (require.main === module) {
  start().catch(async (err) => {
    console.error(formatStartupError(err));
    await pool.end();
    process.exitCode = 1;
  });
}

module.exports = app;
