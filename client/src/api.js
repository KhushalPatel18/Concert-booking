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

function buildQuery(params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      qs.set(k, String(v).trim());
    }
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export async function fetchConcerts(filters = {}, signal) {
  const res = await fetch(`/api/concerts${buildQuery(filters)}`, { signal });
  return parseJsonOrThrow(res, 'Failed to load concerts');
}

export async function fetchConcert(idOrSlug, signal) {
  const res = await fetch(`/api/concerts/${encodeURIComponent(idOrSlug)}`, { signal });
  return parseJsonOrThrow(res, 'Failed to load concert details');
}

export async function fetchSeats(showId, signal, etag) {
  const path = showId
    ? `/api/shows/${encodeURIComponent(showId)}/seats`
    : '/api/seats';
  const res = await fetch(path, {
    signal,
    headers: etag ? { 'If-None-Match': etag } : {},
  });
  if (res.status === 304) return null;
  const data = await parseJsonOrThrow(res, 'Failed to load seats');
  return {
    ...data,
    etag: res.headers.get('ETag'),
    polling: res.headers.get('X-Seat-Updates') === 'poll',
  };
}

export async function suggestBestSeats(showId, count) {
  const path = showId
    ? `/api/shows/${encodeURIComponent(showId)}/seats/suggest?count=${encodeURIComponent(count)}`
    : `/api/seats/suggest?count=${encodeURIComponent(count)}`;
  const res = await fetch(path, { method: 'GET' });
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

export async function fetchStats(showId) {
  const res = await fetch(`/api/stats${buildQuery({ showId })}`, { method: 'GET' });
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

export function holdSeats(session, showId, seatIds) {
  return mutateWithIdempotency({
    session,
    action: 'hold',
    payload: { showId, seatIds },
    method: 'POST',
    url: `/api/shows/${encodeURIComponent(showId)}/holds`,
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

async function adminMutate(session, method, url, body) {
  const res = await fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': session.csrfToken,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return parseJsonOrThrow(res, 'Admin request failed');
}

export async function fetchAdminOverview() {
  const res = await fetch('/api/admin/overview');
  return parseJsonOrThrow(res, 'Failed to load admin overview');
}

export async function fetchAdminConcerts() {
  const res = await fetch('/api/admin/concerts');
  return parseJsonOrThrow(res, 'Failed to load concerts');
}

export function createAdminConcert(session, payload) {
  return adminMutate(session, 'POST', '/api/admin/concerts', payload);
}

export function updateAdminConcert(session, id, payload) {
  return adminMutate(session, 'PATCH', `/api/admin/concerts/${encodeURIComponent(id)}`, payload);
}

export async function fetchAdminVenues() {
  const res = await fetch('/api/admin/venues');
  return parseJsonOrThrow(res, 'Failed to load venues');
}

export function createAdminVenue(session, payload) {
  return adminMutate(session, 'POST', '/api/admin/venues', payload);
}

export function updateAdminVenue(session, id, payload) {
  return adminMutate(session, 'PATCH', `/api/admin/venues/${encodeURIComponent(id)}`, payload);
}

export async function fetchAdminShows(params = {}) {
  const res = await fetch(`/api/admin/shows${buildQuery(params)}`);
  return parseJsonOrThrow(res, 'Failed to load shows');
}

export function createAdminShow(session, payload) {
  return adminMutate(session, 'POST', '/api/admin/shows', payload);
}

export function updateAdminShow(session, id, payload) {
  return adminMutate(session, 'PATCH', `/api/admin/shows/${encodeURIComponent(id)}`, payload);
}

export function updateAdminTier(session, showId, tierId, payload) {
  return adminMutate(
    session,
    'PATCH',
    `/api/admin/shows/${encodeURIComponent(showId)}/tiers/${encodeURIComponent(tierId)}`,
    payload
  );
}

export function updateAdminSeats(session, showId, payload) {
  return adminMutate(
    session,
    'POST',
    `/api/admin/shows/${encodeURIComponent(showId)}/seats/update`,
    payload
  );
}

export async function fetchAdminInventory(showId) {
  const res = await fetch(`/api/admin/shows/${encodeURIComponent(showId)}/inventory`);
  return parseJsonOrThrow(res, 'Failed to load show inventory');
}

export async function fetchAdminBookings(params = {}) {
  const res = await fetch(`/api/admin/bookings${buildQuery(params)}`);
  return parseJsonOrThrow(res, 'Failed to load bookings');
}
