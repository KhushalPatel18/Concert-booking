const db = require('../db');
const { getClientCount } = require('./events');
const { getStats } = require('./stats');

const LATENCY_WINDOW_MS = 5 * 60 * 1000;

const duplicateSeatBookingsStmt = db.prepare(`
  SELECT COUNT(*) AS count
  FROM (
    SELECT seat_id
    FROM bookings
    GROUP BY seat_id
    HAVING COUNT(*) > 1
  )
`);

const state = {
  requests: {
    '2xx': 0,
    '3xx': 0,
    '4xx': 0,
    '5xx': 0,
  },
  holdAttempts: 0,
  holdConflicts: 0,
  expiredPayAttempts: 0,
  holdLatencies: [],
  payLatencies: [],
};

function pruneOldSamples(samples, now) {
  const cutoff = now - LATENCY_WINDOW_MS;
  while (samples.length > 0 && samples[0].ts < cutoff) {
    samples.shift();
  }
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(2));
}

function summarizeLatencies(samples, now) {
  pruneOldSamples(samples, now);
  if (samples.length === 0) {
    return { count: 0, p50: 0, p99: 0 };
  }
  const sorted = samples.map((s) => s.durationMs).sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: percentile(sorted, 50),
    p99: percentile(sorted, 99),
  };
}

function metricsMiddleware(req, res, next) {
  const startedNs = process.hrtime.bigint();

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedNs) / 1e6;
    const now = Date.now();
    const status = res.statusCode;
    const statusClass = `${Math.floor(status / 100)}xx`;
    if (Object.prototype.hasOwnProperty.call(state.requests, statusClass)) {
      state.requests[statusClass] += 1;
    }

    const cleanPath = (req.originalUrl || '').split('?')[0];
    if (req.method === 'POST' && cleanPath === '/api/holds') {
      state.holdAttempts += 1;
      if (status === 409) {
        state.holdConflicts += 1;
      }
      state.holdLatencies.push({ ts: now, durationMs });
      pruneOldSamples(state.holdLatencies, now);
    } else if (req.method === 'POST' && /^\/api\/holds\/[^/]+\/pay$/.test(cleanPath)) {
      if (status === 410) {
        state.expiredPayAttempts += 1;
      }
      state.payLatencies.push({ ts: now, durationMs });
      pruneOldSamples(state.payLatencies, now);
    }
  });

  return next();
}

function getMetrics() {
  const now = Date.now();
  const stats = getStats();
  const duplicateRow = duplicateSeatBookingsStmt.get();
  const oversell = duplicateRow ? duplicateRow.count : 0;

  return {
    serverTime: now,
    requests: { ...state.requests },
    holds: {
      attempts: state.holdAttempts,
      conflicts: state.holdConflicts,
    },
    pay: {
      expiredAttempts: state.expiredPayAttempts,
    },
    latencyMs: {
      hold: summarizeLatencies(state.holdLatencies, now),
      pay: summarizeLatencies(state.payLatencies, now),
    },
    sseClients: getClientCount(),
    oversell,
    integrityOk: stats.ok,
  };
}

module.exports = {
  metricsMiddleware,
  getMetrics,
};
