const fs = require('fs');
const path = require('path');
const express = require('express');
const config = require('./config');
const { pool } = require('./db');
const { seed } = require('./seed');
const asyncRoute = require('./middleware/asyncRoute');
const { formatError } = require('./errors');
const seatsRouter = require('./routes/seats');
const holdsRouter = require('./routes/holds');
const statsRouter = require('./routes/stats');
const eventsRouter = require('./routes/events');
const bookingsRouter = require('./routes/bookings');
const metricsRouter = require('./routes/metrics');
const authRouter = require('./routes/auth');
const { readSession } = require('./middleware/user');
const { startSweeper, stopSweeper } = require('./services/sweeper');
const { closeAllEvents } = require('./services/events');
const { limitIp, limitUser } = require('./middleware/rateLimit');
const { metricsMiddleware } = require('./services/metrics');

const app = express();
const PORT = config.PORT;
const clientDistDir = path.join(__dirname, '..', 'client', 'dist');
const clientIndexHtml = path.join(clientDistDir, 'index.html');

if (config.TRUST_PROXY_HOPS > 0) app.set('trust proxy', config.TRUST_PROXY_HOPS);
app.use(express.json({ limit: '16kb' }));

// Never cache dynamic API responses, track metrics, and apply rate limits.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
app.use('/api', metricsMiddleware);
app.use('/api', limitIp);

// Liveness endpoint used by health checks and the client dev proxy smoke test.
app.get('/api/health', asyncRoute(async (req, res) => {
  const { rows: [{ count }] } = await pool.query('SELECT COUNT(*) AS count FROM seats');
  res.status(200).json({
    ok: true,
    service: 'seat-booking',
    time: new Date().toISOString(),
    seats: count,
    dbPath: 'postgresql',
    holdTtlSeconds: config.HOLD_TTL_SECONDS,
  });
}));

// The event stream is identical for every viewer and carries no user or seat data.
app.use('/api/events', eventsRouter);
app.use('/api', readSession, limitUser);
app.use('/api/auth', authRouter);
app.use('/api/seats', seatsRouter);
app.use('/api/holds', holdsRouter);
app.use('/api/stats', statsRouter);
app.use('/api/bookings', bookingsRouter);
app.use('/api/metrics', metricsRouter);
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
  // Long-term immutable cache for Vite fingerprinted assets under /assets.
  app.use(
    '/assets',
    express.static(path.join(clientDistDir, 'assets'), {
      maxAge: '1y',
      immutable: true,
    })
  );

  // Serve other built static files while keeping any HTML files uncached.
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

  // SPA fallback: any GET not starting with /api returns uncached index.html.
  app.get('*', (req, res, next) => {
    if (req.path === '/api' || req.path.startsWith('/api/')) {
      return next();
    }
    res.set('Cache-Control', 'no-store');
    return res.sendFile(clientIndexHtml);
  });
}

// Central error handler: normalizes all errors into { error: { code, message } }.
app.use((err, req, res, _next) => {
  // Handle malformed JSON request bodies from express.json().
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
    // Database errors may contain row details. Keep credentials and PII out of logs.
    console.error('Request failed', err.name, err.code || status);
  }

  return res.status(status).json(formatError(code, message, err.details));
});

// Only bind a listening socket when executed directly; tests import `app` without listening.
async function start() {
  // Refuse to serve a partially migrated database with broken login or expiry cleanup.
  await pool.query('SELECT token_hash FROM sessions LIMIT 0');
  await seed();
  startSweeper();
  const host = process.env.NODE_ENV === 'test' ? '127.0.0.1' : '0.0.0.0';
  const server = app.listen(PORT, host, () => {
    console.log(
      `Seat booking server listening on http://${host}:${PORT} (DB: PostgreSQL, HOLD_TTL_SECONDS=${config.HOLD_TTL_SECONDS}, MAX_SEATS_PER_HOLD=${config.MAX_SEATS_PER_HOLD})`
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
    console.error('Startup failed (check DATABASE_URL and run npm run db:migrate):', err.message);
    await pool.end();
    process.exitCode = 1;
  });
}

module.exports = app;
