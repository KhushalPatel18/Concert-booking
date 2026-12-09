const fs = require('fs');
const path = require('path');
const express = require('express');
const config = require('./config');
const db = require('./db');
const { seedIfEmpty } = require('./seed');
const { formatError } = require('./errors');
const seatsRouter = require('./routes/seats');
const holdsRouter = require('./routes/holds');
const statsRouter = require('./routes/stats');
const { startSweeper } = require('./services/sweeper');

const app = express();
const PORT = config.PORT;
const clientDistDir = path.join(__dirname, '..', 'client', 'dist');
const clientIndexHtml = path.join(clientDistDir, 'index.html');

// Ensure the seats catalog is populated before accepting requests.
seedIfEmpty(db);

app.use(express.json());

// Never cache dynamic API responses.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// Liveness endpoint used by health checks and the client dev proxy smoke test.
app.get('/api/health', (req, res) => {
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM seats').get();
  res.status(200).json({
    ok: true,
    service: 'seat-booking',
    time: new Date().toISOString(),
    seats: count,
    dbPath: config.DB_PATH,
    holdTtlSeconds: config.HOLD_TTL_SECONDS,
  });
});

app.use('/api/seats', seatsRouter);
app.use('/api/holds', holdsRouter);
app.use('/api/stats', statsRouter);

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
  const code = err.code || (status >= 500 ? 'INTERNAL_ERROR' : 'VALIDATION_ERROR');
  const message =
    status >= 500 ? 'An unexpected internal error occurred' : err.message || 'Request failed';

  if (status >= 500) {
    console.error(err);
  }

  return res.status(status).json(formatError(code, message, err.details));
});

// Only bind a listening socket when executed directly; tests import `app` without listening.
if (require.main === module) {
  if (!process.env.NODE_ENV) {
    process.env.NODE_ENV = 'production';
  }
  startSweeper();
  app.listen(PORT, () => {
    console.log(
      `Seat booking server listening on http://localhost:${PORT} (DB: ${config.DB_PATH}, HOLD_TTL_SECONDS=${config.HOLD_TTL_SECONDS}, MAX_SEATS_PER_HOLD=${config.MAX_SEATS_PER_HOLD})`
    );
    if (!hasClientBuild) {
      console.log('client/dist not found, run npm run build to serve the UI');
    }
  });
}

module.exports = app;
