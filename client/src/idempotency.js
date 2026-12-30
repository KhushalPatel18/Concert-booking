// Pending idempotency keys keyed by "<userId>:<action>:<canonicalPayload>".
// Only keys whose requests failed WITHOUT a definitive HTTP response (network
// error or timeout) remain here so retrying sends the exact same key.
const pendingKeys = new Map();

function generateUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function canonicalPayload(action, payload) {
  if (action === 'hold') {
    const seatIds = Array.isArray(payload?.seatIds) ? [...payload.seatIds].sort() : [];
    return JSON.stringify({ showId: payload?.showId || 'show_default', seatIds });
  }
  if (action === 'pay') {
    return JSON.stringify({
      holdId: payload?.holdId || '',
      simulate: Boolean(payload?.simulate),
    });
  }
  if (action === 'release') {
    return JSON.stringify({
      holdId: payload?.holdId || '',
    });
  }
  return JSON.stringify(payload ?? null);
}

function makeStoreKey(userId, action, payload) {
  return `${userId}:${action}:${canonicalPayload(action, payload)}`;
}

export function getOrCreateIdempotencyKey(userId, action, payload) {
  const storeKey = makeStoreKey(userId, action, payload);
  let key = pendingKeys.get(storeKey);
  if (!key) {
    key = generateUuid();
    pendingKeys.set(storeKey, key);
  }
  return key;
}

export function discardIdempotencyKey(userId, action, payload) {
  const storeKey = makeStoreKey(userId, action, payload);
  pendingKeys.delete(storeKey);
}

export function clearAllPendingKeys() {
  pendingKeys.clear();
}
