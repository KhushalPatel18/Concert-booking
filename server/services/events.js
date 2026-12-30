const HEARTBEAT_MS = 25_000;

let version = 1;
const clients = new Set();
let heartbeatTimer = null;

function ensureHeartbeat() {
  if (heartbeatTimer !== null || clients.size === 0) {
    return;
  }
  heartbeatTimer = setInterval(() => {
    for (const res of clients) {
      try {
        res.write(': heartbeat\n\n');
      } catch {
        clients.delete(res);
      }
    }
    if (clients.size === 0 && heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }, HEARTBEAT_MS);
  heartbeatTimer.unref();
}

function stopHeartbeatIfEmpty() {
  if (clients.size === 0 && heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function getVersion() {
  return version;
}

function getClientCount() {
  return clients.size;
}

/**
 * Advances the monotonic seat-map version and pushes a lightweight SSE event
 * to all connected clients so they refetch /api/seats immediately.
 */
function bumpVersion() {
  version += 1;
  const payload = `data: ${JSON.stringify({ type: 'seats-changed', version })}\n\n`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
  stopHeartbeatIfEmpty();
  return version;
}

function subscribe(req, res) {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  res.write(`: connected version=${version}\n\n`);
  clients.add(res);
  ensureHeartbeat();

  const cleanup = () => {
    clients.delete(res);
    stopHeartbeatIfEmpty();
  };

  req.on('close', cleanup);
  res.on('close', cleanup);
}

function closeAllEvents() {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  for (const res of clients) {
    try {
      res.end();
    } catch {
      // Ignore already-closed sockets during shutdown.
    }
  }
  clients.clear();
}

module.exports = {
  getVersion,
  getClientCount,
  bumpVersion,
  subscribe,
  closeAllEvents,
};
