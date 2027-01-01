const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createClient } = require('./test-client');

// Child processes import the real Vercel entry point, with independent pools
// and module state. Only the test harness binds a loopback socket.
async function serve() {
  assert.equal(process.env.DATABASE_URL, process.env.TEST_DATABASE_URL);
  assert.match(process.env.PGOPTIONS, /^-c search_path=concert_[a-f0-9]{32}$/);
  const interval = global.setInterval;
  global.setInterval = () => assert.fail('Unexpected timer at function import');
  const app = require('../api/handler');
  global.setInterval = interval;
  const { pool } = require('../server/db');
  assert.equal(pool.totalCount, 0);
  assert.equal(pool.options.max, 4);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  process.send(server.address().port);
  process.on('disconnect', () => {
    server.close(() => pool.end());
    server.closeAllConnections();
  });
}

async function batch(label, count, request) {
  const start = performance.now();
  const elapsed = [];
  const statuses = {};
  const results = await Promise.all(Array.from({ length: count }, async (_, i) => {
    const then = performance.now();
    const res = await request(i);
    elapsed.push(performance.now() - then);
    statuses[res.status] = (statuses[res.status] || 0) + 1;
    return res;
  }));
  const ms = performance.now() - start;
  elapsed.sort((a, b) => a - b);
  const percentile = (p) => Math.round(elapsed[Math.ceil(count * p) - 1]);
  console.log(label, statuses, Math.round(ms) + ' ms, ' + (1000 * count / ms).toFixed(1) +
    ' req/s, p50 ' + percentile(0.5) + ' ms, p95 ' + percentile(0.95) + ' ms');
  return results;
}

async function main() {
  const db = await require('./test-database').createTestDatabase();
  const secret = randomBytes(32).toString('hex');
  const children = new Set();
  async function start(ttl = 60) {
    const child = fork(__filename, ['--serve'], {
      env: {
        ...process.env, DEBUG: '', NODE_ENV: 'test', ENCORE_SERVERLESS: '1', SESSION_SECRET: secret,
        RATE_LIMIT_READ_MAX: '5000', RATE_LIMIT_WRITE_MAX: '5000', AUTH_RATE_LIMIT_MAX: '7',
        HOLD_TTL_SECONDS: String(ttl), PG_POOL_MAX: '4', TRUST_PROXY_HOPS: '0',
      },
    });
    children.add(child);
    const [port] = await Promise.race([
      once(child, 'message'),
      once(child, 'exit').then(() => { throw new Error('Function exited before listening'); }),
    ]);
    return createClient('http://127.0.0.1:' + port);
  }
  async function stop() {
    await Promise.all([...children].map(async (child) => {
      if (child.connected) {
        const exit = once(child, 'exit');
        child.disconnect();
        await exit;
      }
      children.delete(child);
    }));
  }

  try {
    let [a, b] = await Promise.all([start(), start()]);
    const alice = await a.register();
    const bob = await b.register();
    const operator = await a.register();
    await require('./promote-admin').promote(operator.user.id);
    const admin = await b.signIn(operator.credentials);
    assert.equal((await a.api('GET', '/api/admin/overview', { user: admin })).status, 200);
    assert.equal((await b.api('GET', '/api/admin/overview', { user: alice })).status, 403);
    const limited = await a.api('POST', '/api/auth/login', {
      user: alice, body: alice.credentials,
      headers: { 'X-Forwarded-For': '192.0.2.42', 'X-Vercel-Forwarded-For': '192.0.2.42' },
    });
    assert.equal(limited.status, 429);
    assert.equal((await a.api('GET', '/api/events')).status, 204);
    assert.equal((await b.api('GET', '/api/shows/show_default/events')).status, 204);
    assert.equal((await a.api('POST', '/api/reset', { user: admin })).status, 404);
    assert.equal((await b.hold({ ...alice, csrfToken: bob.csrfToken }, ['A1'])).status, 403);
    console.log('PASS shared sessions, role checks, CSRF, auth throttling and finite event endpoints');

    const before = await b.getSeats(alice);
    const users = [alice, bob];
    const race = await batch('200 competing holds', 200, (i) =>
      (i % 2 ? a : b).hold(users[i % 2], ['A1']));
    assert.equal(race.filter((r) => r.status === 201).length, 1);
    assert.equal(race.filter((r) => r.status === 409 && r.body.error.code === 'SEAT_TAKEN').length, 199);
    const winner = race.findIndex((r) => r.status === 201);
    const owner = users[winner % 2];
    const id = race[winner].body.holdId;
    const other = winner % 2 ? b : a;
    const changed = await other.api('GET', '/api/seats', {
      user: owner, headers: { 'If-None-Match': before.headers.get('etag') },
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.seats[0].holdId, id);
    const key = randomUUID();
    const payments = await batch('20 checkout retries', 20, (i) => (i % 2 ? a : b).pay(owner, id, key));
    assert.ok(payments.every((r) => r.status === 200 && r.body.paymentReference === payments[0].body.paymentReference));
    assert.equal(payments.filter((r) => r.headers.has('idempotent-replay')).length, 19);
    assert.equal((await b.pay(owner, id, key, { simulate: 'fail' })).status, 422);
    assert.equal((await db.pool.query('SELECT COUNT(*) AS n FROM bookings')).rows[0].n, 1);

    const reads = await batch('500 availability reads', 500, async (i) => {
      const result = await (i % 2 ? a : b).getSeats();
      const seats = result.body.seats;
      assert.equal(seats.length, 500);
      assert.equal(seats[0].status, 'SOLD');
      assert.equal(seats.filter((s) => s.status === 'AVAILABLE').length, 499);
      return { status: result.status, etag: result.headers.get('etag') };
    });
    assert.ok(reads.every((r) => r.status === 200 && r.etag && r.etag === reads[0].etag));
    const disjoint = await Promise.all([a.hold(alice, ['B1', 'B2']), b.hold(bob, ['B3', 'B4'])]);
    assert.ok(disjoint.every((r) => r.status === 201));
    assert.equal((await b.cancel(alice, disjoint[0].body.holdId)).status, 200);
    assert.equal((await a.cancel(bob, disjoint[1].body.holdId)).status, 200);

    await db.pool.query("ALTER TABLE idempotency_keys ADD CONSTRAINT simulate_failure CHECK (key <> 'rollback')");
    assert.equal((await a.hold(alice, ['C1', 'C2'], 'rollback')).status, 500);
    assert.ok((await b.getSeats()).body.seats.every((s) => s.status !== 'HELD'));
    console.log('PASS independent inventory reads, disjoint customers, one payment and rollback');

    await stop();
    const short = await start(2);
    const old = await short.hold(alice, ['A2', 'A3']);
    assert.equal(old.status, 201);
    const held = await short.getSeats(alice);
    assert.equal(held.body.seats[1].holdId, old.body.holdId);
    await stop();
    await new Promise((resolve) => setTimeout(resolve, 2100));
    [a, b] = await Promise.all([start(), start()]);
    const after = await b.api('GET', '/api/seats', {
      user: alice, headers: { 'If-None-Match': held.headers.get('etag') },
    });
    assert.equal(after.status, 200);
    assert.notEqual(after.headers.get('etag'), held.headers.get('etag'));
    assert.equal(after.body.seats[1].status, 'AVAILABLE');
    const expired = await a.api('GET', '/api/admin/bookings?status=EXPIRED', { user: admin });
    assert.ok(expired.body.items.some((item) => item.holdId === old.body.holdId && item.status === 'EXPIRED'));
    const change = await a.api('PATCH', '/api/admin/shows/show_default/tiers/' + after.body.seats[1].tierId, {
      user: admin, body: { pricePaise: 612345 },
    });
    assert.equal(change.status, 200);
    const block = await b.api('POST', '/api/admin/shows/show_default/seats/update', {
      user: admin, body: { action: 'BLOCK', seatIds: ['A3'] },
    });
    assert.equal(block.status, 200);
    const replacement = await b.hold(bob, ['A2']);
    assert.equal(replacement.status, 201);
    assert.equal(replacement.body.totalPaise, 612345);
    assert.equal((await a.pay(alice, old.body.holdId)).status, 410);
    assert.equal((await a.pay(bob, replacement.body.holdId)).body.totalPaise, 612345);
    const final = (await b.getSeats()).body.seats;
    const replayKey = randomUUID();
    const same = await Promise.all([a.hold(alice, ['C1'], replayKey), b.hold(alice, ['C1'], replayKey)]);
    assert.ok(same.every((r) => r.status === 201));
    assert.equal(same[0].body.holdId, same[1].body.holdId);
    assert.equal(same.filter((r) => r.headers.has('idempotent-replay')).length, 1);
    assert.equal((await a.cancel(alice, same[0].body.holdId)).status, 200);
    assert.equal(final[2].status, 'BLOCKED');
    assert.equal(final[0].pricePaise, 500000);
    assert.equal((await b.getStats()).body.ok, true);
    assert.equal((await a.api('POST', '/api/auth/logout', { user: alice })).status, 204);
    assert.equal((await b.api('GET', '/api/bookings/mine', { user: alice })).status, 401);
    console.log('PASS downtime expiry, admin inventory, reprice, late checkout, historical prices and logout');
  } finally {
    await stop();
    await db.cleanup();
  }
}

(process.argv.includes('--serve') ? serve() : main()).catch((err) => {
  console.error(err);
  process.exitCode = 1;
  if (process.connected) process.disconnect();
});
