import {
  discardIdempotencyKey,
  getOrCreateIdempotencyKey,
} from './idempotency.js';

const MUTATION_TIMEOUT_MS = 10_000;

export class ApiRequestError extends Error {
  constructor({ kind, status = 0, code = 'NETWORK_ERROR', message, details, retryAfter }) {
    super(message);
    this.name = 'ApiRequestError';
    this.kind = kind; // 'http' | 'network'
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfter = retryAfter;
  }
}

async function parseJsonOrThrow(res, fallbackMessage) {
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (['AUTH_REQUIRED', 'INVALID_CSRF'].includes(data?.error?.code)) {
      window.dispatchEvent(new Event('session-changed'));
    }
    throw new ApiRequestError({
      kind: 'http',
      status: res.status,
      code: data?.error?.code || 'INTERNAL_ERROR',
      message: data?.error?.message || `${fallbackMessage} (${res.status})`,
      details: data?.error?.details,
      retryAfter: res.headers.get('Retry-After'),
    });
  }
  return data;
}

let pendingSession;
export function fetchSession(force = false) {
  // Coalesce initial loads so two guest cookies cannot race in React Strict Mode.
  if (pendingSession && !force) return pendingSession.promise;
  pendingSession?.controller.abort();
  const controller = new AbortController();
  const promise = fetch('/api/auth/me', { cache: 'no-store', signal: controller.signal })
    .then((res) => parseJsonOrThrow(res, 'Could not check your session.'))
    .finally(() => {
      if (pendingSession?.controller === controller) pendingSession = null;
    });
  pendingSession = { controller, promise };
  return promise;
}

export async function authRequest(action, csrfToken, body = {}) {
  const res = await fetch('/api/auth/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify(body),
  });
  return parseJsonOrThrow(res, 'Could not complete the request.');
}

export async function fetchSeats(signal) {
  const res = await fetch('/api/seats', { signal });
  return parseJsonOrThrow(res, 'Failed to load seats');
}

export async function suggestBestSeats(count) {
  const res = await fetch(`/api/seats/suggest?count=${encodeURIComponent(count)}`, {
    method: 'GET',
  });
  return parseJsonOrThrow(res, 'Failed to find seats');
}

export async function fetchMyBookings() {
  const res = await fetch('/api/bookings/mine');
  return parseJsonOrThrow(res, 'Failed to load bookings');
}

export async function fetchMetrics() {
  const res = await fetch('/api/metrics', { method: 'GET' });
  return parseJsonOrThrow(res, 'Failed to load metrics');
}

export async function fetchStats() {
  const res = await fetch('/api/stats', { method: 'GET' });
  return parseJsonOrThrow(res, 'Failed to load stats');
}

async function mutateWithIdempotency({ session, action, payload, method, url, body }) {
  const userId = session.user.id;
  const idempotencyKey = getOrCreateIdempotencyKey(userId, action, payload);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), MUTATION_TIMEOUT_MS);

  let res;
  try {
    const headers = {
      'X-CSRF-Token': session.csrfToken,
      'Idempotency-Key': idempotencyKey,
    };
    const init = {
      method,
      headers,
      signal: controller.signal,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    res = await fetch(url, init);
  } catch {
    throw new ApiRequestError({
      kind: 'network',
      code: 'NETWORK_ERROR',
      message: 'Could not reach the server. Retrying is safe, nothing is charged twice.',
    });
  } finally {
    clearTimeout(timeoutId);
  }

  discardIdempotencyKey(userId, action, payload);
  return parseJsonOrThrow(res, 'Request failed');
}

export function holdSeats(session, seatIds) {
  return mutateWithIdempotency({
    session,
    action: 'hold',
    payload: { seatIds },
    method: 'POST',
    url: '/api/holds',
    body: { seatIds },
  });
}

export function payHold(session, holdId, simulateFail = false) {
  const body = simulateFail ? { simulate: 'fail' } : {};
  return mutateWithIdempotency({
    session,
    action: 'pay',
    payload: { holdId, simulate: simulateFail },
    method: 'POST',
    url: `/api/holds/${encodeURIComponent(holdId)}/pay`,
    body,
  });
}

export function releaseHold(session, holdId) {
  return mutateWithIdempotency({
    session,
    action: 'release',
    payload: { holdId },
    method: 'DELETE',
    url: `/api/holds/${encodeURIComponent(holdId)}`,
  });
}
