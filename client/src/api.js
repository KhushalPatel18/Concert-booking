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

export async function fetchSeats(userId, signal) {
  const res = await fetch('/api/seats', {
    method: 'GET',
    headers: userId ? { 'X-User-Id': userId } : {},
    signal,
  });
  return parseJsonOrThrow(res, 'Failed to load seats');
}

export async function suggestBestSeats(count) {
  const res = await fetch(`/api/seats/suggest?count=${encodeURIComponent(count)}`, {
    method: 'GET',
  });
  return parseJsonOrThrow(res, 'Failed to find seats');
}

export async function fetchMyBookings(userId) {
  const res = await fetch('/api/bookings/mine', {
    method: 'GET',
    headers: { 'X-User-Id': userId },
  });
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

export async function resetAllSeatsApi() {
  const res = await fetch('/api/reset', { method: 'POST' });
  return parseJsonOrThrow(res, 'Failed to reset seats');
}

async function mutateWithIdempotency({ userId, action, payload, method, url, body }) {
  const idempotencyKey = getOrCreateIdempotencyKey(userId, action, payload);

  if (import.meta.env.DEV) {
    console.debug(`[api] ${method} ${url} Idempotency-Key=${idempotencyKey}`);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), MUTATION_TIMEOUT_MS);

  let res;
  try {
    const headers = {
      'X-User-Id': userId,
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

export function holdSeats(userId, seatIds) {
  return mutateWithIdempotency({
    userId,
    action: 'hold',
    payload: { seatIds },
    method: 'POST',
    url: '/api/holds',
    body: { seatIds },
  });
}

export function payHold(userId, holdId, simulateFail = false) {
  const body = simulateFail ? { simulate: 'fail' } : {};
  return mutateWithIdempotency({
    userId,
    action: 'pay',
    payload: { holdId, simulate: simulateFail },
    method: 'POST',
    url: `/api/holds/${encodeURIComponent(holdId)}/pay`,
    body,
  });
}

export function releaseHold(userId, holdId) {
  return mutateWithIdempotency({
    userId,
    action: 'release',
    payload: { holdId },
    method: 'DELETE',
    url: `/api/holds/${encodeURIComponent(holdId)}`,
  });
}
