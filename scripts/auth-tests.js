const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

async function signupAndValidation(client, pool) {
  const guest = await client.guest();
  const body = {
    email: '  Customer@Example.TEST  ', fullName: '  Test Person  ',
    password: crypto.randomUUID(), role: 'admin',
  };
  const signup = (values) => client.api('POST', '/api/auth/signup', { user: guest, body: values });
  for (const invalid of [{ email: 'bad' }, { password: 'short' }, { fullName: '  ' }]) {
    assert.equal((await signup({ ...body, ...invalid })).status, 400);
  }
  const results = await Promise.all([signup(body), signup({ ...body, email: 'customer@example.test' })]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  const { user } = results.find((r) => r.status === 201).body;
  assert.equal(user.email, 'customer@example.test');
  assert.equal(user.fullName, 'Test Person');
  assert.equal(user.role, 'customer');
  assert.deepEqual(Object.keys(user).sort(), ['email', 'fullName', 'id', 'role']);
  const { rows: [stored] } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
  assert.match(stored.password_hash, /^\$argon2id\$/);
  assert.notEqual(stored.password_hash, body.password);
  const wrong = await client.api('POST', '/api/auth/login', {
    user: guest, body: { ...body, password: crypto.randomUUID() },
  });
  const unknown = await client.api('POST', '/api/auth/login', {
    user: guest, body: { ...body, email: 'unknown@example.test' },
  });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.deepEqual(wrong.body, unknown.body);
  return 'normalized, unique, Argon2id, no role injection';
}

async function sessionLifecycle(client, pool, restart) {
  const who = async (user) => (await client.api('GET', '/api/auth/me', { user })).body.user;
  const account = await client.register();
  const rotated = await client.signIn(account.credentials, account);
  assert.notEqual(rotated.cookie, account.cookie);
  assert.notEqual(rotated.csrfToken, account.csrfToken);
  assert.equal(await who(account), null);
  await restart();
  assert.deepEqual(await who(rotated), account.user);
  const response = await client.api('POST', '/api/auth/logout', { user: rotated });
  assert.equal(response.status, 204);
  assert.match(response.headers.get('set-cookie'), /Expires=Thu, 01 Jan 1970/i);
  assert.equal(await who(rotated), null);
  assert.equal((await client.getSeats(rotated)).status, 200);
  assert.equal((await client.hold(rotated, ['A2'])).status, 401);

  const expiring = await client.signIn(account.credentials);
  await pool.query(`
    UPDATE sessions SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
    WHERE user_id = $1
  `, [account.user.id]);
  assert.equal(await who(expiring), null);
  assert.equal((await client.api('GET', '/api/bookings/mine', { user: expiring })).status, 401);
  return 'rotation, restart, revocation, expiry';
}

async function guestAndForgery(client) {
  const headers = { 'X-User-Id': client.admin.user.id };
  for (const [method, route] of [
    ['POST', '/api/holds'], ['POST', '/api/shows/show_default/holds'],
    ['POST', '/api/holds/missing/pay'], ['DELETE', '/api/holds/missing'],
    ['GET', '/api/bookings/mine'], ['GET', '/api/metrics'],
    ['GET', '/api/admin/overview'], ['POST', '/api/admin/concerts'],
    ['POST', '/api/reset'],
  ]) {
    assert.equal((await client.api(method, route, { headers })).status, 401);
  }
  const actual = client.users[1];
  const me = await client.api('GET', '/api/auth/me', { user: actual, headers });
  assert.deepEqual(me.body.user, actual.user);
  const seats = await client.api('GET', '/api/seats', { headers });
  assert.equal(seats.status, 200);
  assert.ok(seats.body.seats.every((seat) => !seat.mine && !seat.holdId && !seat.expiresAt));
  assert.match(seats.headers.get('vary'), /Cookie/i);
  return 'guest browsing only, forged headers ignored';
}

async function csrf(client) {
  const guest = await client.guest();
  const customer = client.users[0];
  for (const [method, route, user] of [
    ['POST', '/api/auth/login', guest], ['POST', '/api/auth/signup', guest],
    ['POST', '/api/auth/logout', customer], ['POST', '/api/holds', customer],
    ['POST', '/api/shows/show_default/holds', customer],
    ['POST', '/api/holds/missing/pay', customer], ['DELETE', '/api/holds/missing', customer],
    ['POST', '/api/admin/concerts', client.admin],
    ['POST', '/api/reset', client.admin],
  ]) {
    for (const headers of [{}, { 'X-CSRF-Token': client.users[1].csrfToken }]) {
      const result = await client.api(method, route, { user, csrf: false, headers });
      assert.equal(result.status, 403);
      assert.equal(result.body.error.code, 'INVALID_CSRF');
    }
  }
  const crossSite = await client.api('POST', '/api/auth/logout', {
    user: customer, headers: { 'Sec-Fetch-Site': 'cross-site' },
  });
  assert.equal(crossSite.status, 403);
  return 'missing, wrong-session and cross-site tokens rejected';
}

async function adminRole(client) {
  const customer = await client.register({ role: 'admin' });
  const forged = { user: customer, headers: { 'X-User-Id': client.admin.user.id } };
  assert.equal((await client.api('GET', '/api/metrics', forged)).status, 403);
  assert.equal((await client.api('GET', '/api/admin/overview', forged)).status, 403);
  assert.equal((await client.api('POST', '/api/reset', forged)).status, 403);
  const { promote } = require('./promote-admin');
  await promote(customer.user.id);
  assert.equal((await client.api('GET', '/api/metrics', forged)).status, 401);
  const admin = await client.signIn(customer.credentials);
  assert.equal(admin.user.role, 'admin');
  assert.equal((await client.api('GET', '/api/metrics', { user: admin })).status, 200);
  assert.equal((await client.api('GET', '/api/admin/overview', { user: admin })).status, 200);
  return 'promotion revokes old sessions';
}

async function ownership(client) {
  const [first, second] = client.users;
  const competitors = [first, second];
  const race = await Promise.all(competitors.map((user) => client.hold(user, ['G5'])));
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);
  const winner = race.findIndex((r) => r.status === 201);
  const owner = competitors[winner];
  const other = competitors[1 - winner];
  const id = race[winner].body.holdId;
  const mine = await client.getSeats(owner);
  const theirs = await client.getSeats(other);
  assert.notEqual(mine.headers.get('etag'), theirs.headers.get('etag'));
  assert.equal(mine.body.seats.find((s) => s.id === 'G5').holdId, id);
  const hidden = theirs.body.seats.find((s) => s.id === 'G5');
  assert.ok(!hidden.mine && !hidden.holdId && !hidden.expiresAt);
  assert.equal((await client.cancel(other, id)).status, 403);
  assert.equal((await client.pay(other, id)).status, 403);
  assert.equal((await client.pay(owner, id)).status, 200);
  const history = (user) => client.api('GET', '/api/bookings/mine', {
    user, headers: { 'X-User-Id': owner.user.id },
  });
  assert.equal((await history(owner)).body.bookings[0].holdId, id);
  assert.deepEqual((await history(other)).body.bookings, []);
  assert.equal((await client.api('GET', `/api/bookings/mine/${id}`, { user: other })).status, 403);
  return 'one winner, private projections and ticket history';
}

async function activeHold(client, pool) {
  const a = client.users[7];
  const b = await client.signIn(a.credentials);
  const race = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    client.hold(i % 2 ? a : b, ['H' + (i + 1)], 'parallel-' + i)
  ));
  const winner = race.findIndex((r) => r.status === 201);
  assert.equal(race.filter((r) => r.status === 201).length, 1);
  assert.equal(race.filter((r) => r.body.error?.code === 'ACTIVE_HOLD_EXISTS').length, 19);
  const original = race[winner].body;
  const replay = await client.hold(b, original.seatIds, 'parallel-' + winner);
  assert.deepEqual(replay.body, original);
  assert.equal(replay.headers.get('idempotent-replay'), 'true');
  const lock = await pool.connect();
  try {
    await lock.query('BEGIN');
    await lock.query('SELECT id FROM holds WHERE id = $1 FOR UPDATE', [original.holdId]);
    await new Promise((resolve) => setTimeout(resolve, original.expiresAt - original.serverTime + 100));
    const replacement = await client.hold(b, ['H30']);
    assert.equal(replacement.status, 201);
    assert.equal((await client.cancel(a, replacement.body.holdId)).status, 200);
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
  }
  return 'two sessions, 20 disjoint seats, one live hold, immediate re-hold after expiry';
}

async function archiveMigration(client, pool) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const schema = 'archive_' + crypto.randomBytes(12).toString('hex');
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`SET LOCAL search_path TO "${schema}"`);
    const sql = (name) => fs.readFile(path.join(__dirname, '../server/migrations', name), 'utf8');
    await db.query(await sql('001_booking.sql'));
    await db.query(`
      INSERT INTO holds VALUES ('paid','old-owner','PAID',1000,500000,0,'ref');
      INSERT INTO seats VALUES ('A1','A',1,500000,'SOLD','paid',NULL);
      INSERT INTO hold_seats VALUES ('paid','A1');
      INSERT INTO bookings VALUES ('booking','paid','old-owner','A1',500000,10);
      INSERT INTO idempotency_keys VALUES ('old-owner','key','hash','{}',200,10);
    `);
    await db.query(await sql('002_accounts.sql'));
    await db.query(await sql('003_multi_concert.sql'));
    const { rows } = await db.query(`
      SELECT u.archived, u.email, u.password_hash, s.status, s.show_id,
             h.show_id AS hold_show_id, h.booking_reference, b.show_id AS bkg_show_id, b.ticket_code
      FROM bookings b JOIN holds h ON b.hold_id=h.id AND b.user_id=h.user_id
      JOIN seats s ON b.show_id=s.show_id AND b.seat_id=s.id JOIN users u ON b.user_id=u.id
      JOIN idempotency_keys k ON k.user_id=u.id
    `);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].archived, true);
    assert.equal(rows[0].email, null);
    assert.equal(rows[0].password_hash, null);
    assert.equal(rows[0].status, 'SOLD');
    assert.equal(rows[0].show_id, 'show_default');
    assert.equal(rows[0].hold_show_id, 'show_default');
    assert.equal(rows[0].bkg_show_id, 'show_default');
    assert.match(rows[0].booking_reference, /^CB-LEGACY-/);
    assert.match(rows[0].ticket_code, /^TKT-LEGACY-/);

    await db.query('SAVEPOINT sp_orphan_fk');
    await assert.rejects(db.query("UPDATE bookings SET user_id='unregistered'"), { code: '23503' });
    await db.query('ROLLBACK TO SAVEPOINT sp_orphan_fk');
    await db.query('RELEASE SAVEPOINT sp_orphan_fk');

    // Verify independent A1 seat (and A2) are allowed in a second show while cross-show linking fails.
    await db.query(`
      INSERT INTO shows (id, event_id, venue_id, label, starts_at, booking_opens_at, booking_closes_at, status, seat_rows, seats_per_row)
      VALUES ('show_second', 'evt_aurora_pulse', 'venue_indira_dome', 'Night 2', now() + interval '20 days', now() - interval '1 day', now() + interval '20 days', 'ON_SALE', 2, 2);
      INSERT INTO pricing_tiers (id, show_id, tier_key, name, price_paise, row_start, row_end, sort_order)
      VALUES ('tier_second', 'show_second', 'premium', 'Premium', 400000, 'A', 'B', 1);
      INSERT INTO seats (show_id, id, row_label, number, price, tier_id)
      VALUES ('show_second', 'A1', 'A', 1, 400000, 'tier_second'),
             ('show_second', 'A2', 'A', 2, 400000, 'tier_second');
    `);
    // Use A2 in show_second so we test the composite foreign key (23503) rather than PK uniqueness on ('paid', 'A1').
    await db.query('SAVEPOINT sp_cross_show_fk');
    await assert.rejects(
      db.query("INSERT INTO hold_seats (hold_id, show_id, seat_id) VALUES ('paid', 'show_second', 'A2')"),
      { code: '23503' }
    );
    await db.query('ROLLBACK TO SAVEPOINT sp_cross_show_fk');
    await db.query('RELEASE SAVEPOINT sp_cross_show_fk');
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
  return 'Phase 1→2→3 history preserved, refs backfilled, cross-show FK enforced';
}

const accountTests = [
  ['Signup, duplicate email & invalid login', signupAndValidation],
  ['Session lifecycle', sessionLifecycle],
  ['Unauthorized requests and forgery', guestAndForgery],
  ['CSRF protection', csrf],
  ['Admin authorization', adminRole],
  ['Two customers and booking ownership', ownership],
  ['One live hold per account', activeHold],
  ['Migration with historical records', archiveMigration],
];

module.exports = { accountTests };
