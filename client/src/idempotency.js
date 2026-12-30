// Pending idempotency keys keyed by "<userId>:<action>:<canonicalPayload>".
// Only keys whose requests failed WITHOUT a definitive HTTP response (network
// error or 10s timeout) remain here so the user's retry sends the exact same key.
const pendingKeys = new Map();

function generateUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback for non-secure contexts if ever needed.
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
    return JSON.stringify({ seatIds });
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

/**
 * Returns the pending Idempotency-Key for this user + action + canonical payload,
 * or creates and stores a fresh UUID if none is pending.
 */
export function getOrCreateIdempotencyKey(userId, action, payload) {
  const storeKey = makeStoreKey(userId, action, payload);
  let key = pendingKeys.get(storeKey);
  if (!key) {
    key = generateUuid();
    pendingKeys.set(storeKey, key);
  }
  return key;
}

/**
 * Discards the pending Idempotency-Key once ANY definitive HTTP response arrives.
 *
 * Why discard on 402/409/etc. instead of keeping the key:
 * The server stores 4xx business responses (such as 402 PAYMENT_FAILED or 409 SEAT_TAKEN)
 * against the Idempotency-Key and replays them verbatim. A deliberate retry after receiving
 * a response (e.g. retrying payment after a simulated failure, or retrying after resolving an
 * issue) must therefore use a brand-new key, whereas a retry after a network drop or timeout
 * (no response received) reuses the pending key so the server never executes the action twice.
 */
export function discardIdempotencyKey(userId, action, payload) {
  const storeKey = makeStoreKey(userId, action, payload);
  pendingKeys.delete(storeKey);
}

export function clearPendingKeysForUser(userId) {
  const prefix = `${userId}:`;
  for (const k of pendingKeys.keys()) {
    if (k.startsWith(prefix)) {
      pendingKeys.delete(k);
    }
  }
}

export function clearAllPendingKeys() {
  pendingKeys.clear();
}
