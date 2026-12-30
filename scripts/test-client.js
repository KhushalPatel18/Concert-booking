const crypto = require('node:crypto');
const assert = require('node:assert/strict');

function session(response) {
  const raw = response.headers.get('set-cookie');
  assert.match(raw, /HttpOnly/i);
  assert.match(raw, /SameSite=Lax/i);
  return { cookie: raw.split(';')[0], ...response.body };
}

function createClient(baseUrl) {
  async function api(method, apiPath, { user, key, body, headers: extra, csrf = true } = {}) {
    const headers = {};
    if (user) {
      headers.Cookie = user.cookie;
      if (csrf && method !== 'GET') headers['X-CSRF-Token'] = user.csrfToken;
    }
    Object.assign(headers, extra);
    if (key !== undefined && key !== null) {
      headers['Idempotency-Key'] = key;
    }
    let payload;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }

    const res = await fetch(`${baseUrl}${apiPath}`, {
      method,
      headers,
      body: payload,
    });

    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }

    return {
      status: res.status,
      body: parsed,
      headers: res.headers,
    };
  }

  function hold(user, seatIds, key = crypto.randomUUID(), showId = undefined) {
    const body = showId ? { showId, seatIds } : { seatIds };
    return api('POST', '/api/holds', { user, key, body });
  }

  function holdInShow(user, showId, seatIds, key = crypto.randomUUID()) {
    return api('POST', `/api/shows/${encodeURIComponent(showId)}/holds`, {
      user,
      key,
      body: { seatIds },
    });
  }

  function pay(user, holdId, key = crypto.randomUUID(), body = {}) {
    return api('POST', `/api/holds/${holdId}/pay`, { user, key, body });
  }

  function cancel(user, holdId, key = crypto.randomUUID()) {
    return api('DELETE', `/api/holds/${holdId}`, { user, key });
  }

  function getSeats(user, showId = undefined) {
    const route = showId ? `/api/shows/${encodeURIComponent(showId)}/seats` : '/api/seats';
    return api('GET', route, { user });
  }

  function getStats(showId = undefined) {
    const route = showId ? `/api/stats?showId=${encodeURIComponent(showId)}` : '/api/stats';
    return api('GET', route);
  }

  async function guest() {
    const response = await api('GET', '/api/auth/me');
    assert.equal(response.status, 200);
    assert.equal(response.body.user, null);
    return session(response);
  }

  async function signIn(credentials, previous) {
    const user = previous || await guest();
    const response = await api('POST', '/api/auth/login', { user, body: credentials });
    assert.equal(response.status, 200);
    return session(response);
  }

  async function register(overrides = {}) {
    const user = await guest();
    const body = {
      fullName: 'Test Customer',
      email: crypto.randomUUID() + '@example.test',
      password: crypto.randomBytes(24).toString('hex'),
      ...overrides,
    };
    const signup = await api('POST', '/api/auth/signup', { user, body });
    assert.equal(signup.status, 201);
    const credentials = { email: body.email, password: body.password };
    const loggedIn = await signIn(credentials, user);
    assert.equal(signup.body.user.id, loggedIn.user.id);
    return { ...loggedIn, credentials };
  }

  return { baseUrl, api, hold, holdInShow, pay, cancel, getSeats, getStats, guest, signIn, register };
}

async function prepareCustomers(client) {
  client.users = [];
  for (let batch = 0; batch < 25; batch++) {
    const users = await Promise.all(Array.from({ length: 4 }, () => client.register()));
    client.users.push(...users);
  }
  const admin = await client.register();
  const { promote } = require('./promote-admin');
  await promote(admin.user.id);
  client.admin = await client.signIn(admin.credentials);
}

module.exports = { createClient, prepareCustomers };
