const { SERVERLESS } = require('../config');
const HEARTBEAT_MS = 25_000;

let globalVersion = 1;
const showVersions = new Map();
const globalClients = new Set();
const showClients = new Map();
let heartbeatTimer = null;

function totalClients() {
  let count = globalClients.size;
  for (const set of showClients.values()) {
    count += set.size;
  }
  return count;
}

function stopHeartbeatIfEmpty() {
  if (totalClients() === 0 && heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function removeClient(res, showId) {
  if (showId) {
    const set = showClients.get(showId);
    if (set) {
      set.delete(res);
      if (set.size === 0) showClients.delete(showId);
    }
  } else {
    globalClients.delete(res);
  }
  stopHeartbeatIfEmpty();
}

function writeSafe(set, payload, showId = null) {
  if (!set) return;
  for (const res of set) {
    try {
      res.write(payload);
    } catch {
      removeClient(res, showId);
    }
  }
}

function ensureHeartbeat() {
  if (heartbeatTimer !== null || totalClients() === 0) {
    return;
  }
  heartbeatTimer = setInterval(() => {
    writeSafe(globalClients, ': heartbeat\n\n', null);
    for (const [showId, set] of showClients.entries()) {
      writeSafe(set, ': heartbeat\n\n', showId);
    }
    stopHeartbeatIfEmpty();
  }, HEARTBEAT_MS);
  heartbeatTimer.unref();
}

function getVersion(showId = null) {
  if (!showId) return globalVersion;
  return showVersions.get(showId) ?? 1;
}

function getClientCount(showId = null) {
  if (showId) {
    return showClients.get(showId)?.size ?? 0;
  }
  return totalClients();
}

function getClientCountsByShow() {
  const counts = { global: globalClients.size };
  for (const [showId, set] of showClients.entries()) {
    counts[showId] = set.size;
  }
  return counts;
}

/**
 * Advances monotonic version and pushes a lightweight SSE event scoped to the
 * mutated show (plus global listeners). When showId is omitted (e.g. test reset),
 * every tracked show version is bumped and all listeners are notified.
 */
function bumpVersion(showId = null) {
  if (SERVERLESS) return;
  globalVersion += 1;
  if (showId) {
    const nextShowVersion = (showVersions.get(showId) ?? 1) + 1;
    showVersions.set(showId, nextShowVersion);

    const showPayload = `data: ${JSON.stringify({ type: 'seats-changed', showId, version: nextShowVersion })}\n\n`;
    writeSafe(showClients.get(showId), showPayload, showId);

    const globalPayload = `data: ${JSON.stringify({ type: 'seats-changed', showId, version: globalVersion })}\n\n`;
    writeSafe(globalClients, globalPayload, null);

    stopHeartbeatIfEmpty();
    return nextShowVersion;
  }

  for (const [trackedShowId, current] of showVersions.entries()) {
    const next = current + 1;
    showVersions.set(trackedShowId, next);
    const payload = `data: ${JSON.stringify({ type: 'seats-changed', showId: trackedShowId, version: next })}\n\n`;
    writeSafe(showClients.get(trackedShowId), payload, trackedShowId);
  }
  const globalPayload = `data: ${JSON.stringify({ type: 'seats-changed', version: globalVersion })}\n\n`;
  writeSafe(globalClients, globalPayload, null);

  stopHeartbeatIfEmpty();
  return globalVersion;
}

function subscribe(req, res, showId = null) {
  // A 204 also stops legacy EventSource clients from reconnecting forever.
  if (SERVERLESS) return res.status(204).end();
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const currentVersion = getVersion(showId);
  res.write(`: connected version=${currentVersion}${showId ? ` showId=${showId}` : ''}\n\n`);

  if (showId) {
    let set = showClients.get(showId);
    if (!set) {
      set = new Set();
      showClients.set(showId, set);
    }
    set.add(res);
  } else {
    globalClients.add(res);
  }
  ensureHeartbeat();

  const cleanup = () => removeClient(res, showId);
  req.on('close', cleanup);
  res.on('close', cleanup);
}

function closeAllEvents() {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  for (const res of globalClients) {
    try { res.end(); } catch { /* ignore */ }
  }
  globalClients.clear();
  for (const set of showClients.values()) {
    for (const res of set) {
      try { res.end(); } catch { /* ignore */ }
    }
  }
  showClients.clear();
}

module.exports = {
  getVersion,
  getClientCount,
  getClientCountsByShow,
  bumpVersion,
  subscribe,
  closeAllEvents,
};
