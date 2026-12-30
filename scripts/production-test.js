const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { createClient } = require('./test-client');

process.env.NODE_ENV = 'production';
process.env.ENABLE_TEST_RESET = 'true';
process.env.TRUST_PROXY_HOPS = '0';
process.env.AUTH_RATE_LIMIT_MAX = '2';
process.env.SESSION_SECRET = '';
const { createTestDatabase } = require('./test-database');

async function main() {
  const db = await createTestDatabase();
  let server;
  try {
    assert.throws(() => require('../server/middleware/user'), /SESSION_SECRET/);
    process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');
    const app = require('../server/index');
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const client = createClient('http://127.0.0.1:' + server.address().port);
    const guest = await client.guest();

    assert.equal((await client.api('GET', '/api/concerts')).status, 200);
    assert.equal((await client.api('GET', '/api/admin/overview')).status, 401);

    const body = {
      fullName: 'Production Test', email: 'customer@example.test', password: crypto.randomUUID(),
    };
    const signup = await client.api('POST', '/api/auth/signup', { user: guest, body });
    assert.equal(signup.status, 201);
    await require('./promote-admin').promote(signup.body.user.id);
    const login = await client.api('POST', '/api/auth/login', { user: guest, body });
    assert.equal(login.status, 200);
    const raw = login.headers.get('set-cookie');
    assert.match(raw, /^__Host-concert=s\./);
    for (const flag of ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/']) {
      assert.ok(raw.split('; ').includes(flag));
    }
    assert.doesNotMatch(raw, /Domain=/i);
    assert.match(login.headers.get('cache-control'), /no-store/);
    console.log('PASS production secret required, Secure host-only cookie and no-store');

    const user = { cookie: raw.split(';')[0], ...login.body };
    assert.equal(user.user.role, 'admin');
    assert.equal((await client.api('GET', '/api/metrics', { user })).status, 200);
    assert.equal((await client.api('GET', '/api/admin/overview', { user })).status, 200);
    assert.equal((await client.api('POST', '/api/reset', { user })).status, 404);
    const limited = await client.api('POST', '/api/auth/login', {
      user, body, headers: { 'X-Forwarded-For': '192.0.2.1' },
    });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    console.log('PASS production admin API gated, reset unavailable, auth IP limit and Retry-After');
  } finally {
    server?.close();
    server?.closeAllConnections();
    await db.cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
