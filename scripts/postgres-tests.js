const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');

async function testPaymentHistory(client, restart, ttlSeconds) {
  const user = client.users[4];
  const before = (await client.getStats()).body.bookings.revenuePaise;
  const seatIds = ['A1', 'C1', 'F1'];
  const hold = await client.hold(user, seatIds);
  assert.equal(hold.status, 201);
  const { holdId, expiresAt, serverTime, totalPaise } = hold.body;
  assert.equal(hold.body.showId, 'show_default');
  assert.equal(totalPaise, 950000);
  assert.ok(Number.isSafeInteger(serverTime) && Number.isSafeInteger(expiresAt));
  assert.equal(expiresAt - serverTime, ttlSeconds * 1000);
  const mine = (await client.getSeats(user)).body;
  assert.ok(Number.isSafeInteger(mine.serverTime));
  assert.equal(mine.seats[0].expiresAt, expiresAt);

  const failKey = crypto.randomUUID();
  const decline = () => client.pay(user, holdId, failKey, { simulate: 'fail' });
  const failed = await decline();
  assert.equal(failed.status, 402);
  assert.equal(failed.body.error.code, 'PAYMENT_FAILED');
  assert.equal((await decline()).headers.get('idempotent-replay'), 'true');
  assert.equal((await client.getSeats(user)).body.seats[0].holdId, holdId);
  assert.equal((await client.pay(user, holdId, failKey)).status, 422);

  const key = crypto.randomUUID();
  const payment = await client.pay(user, holdId, key);
  assert.equal(payment.status, 200);
  assert.equal(payment.body.totalPaise, totalPaise);
  assert.equal(payment.body.simulated, true);
  assert.match(payment.body.paymentReference, /^pay_/);
  assert.match(payment.body.bookingReference, /^CB-/);
  assert.equal(payment.body.ticketCodes.length, 3);
  payment.body.ticketCodes.forEach((code) => assert.match(code, /^TKT-/));
  assert.equal((await client.getStats()).body.bookings.revenuePaise, before + totalPaise);

  const history = async () => (await client.api('GET', '/api/bookings/mine', { user })).body.bookings;
  const tickets = await history();
  assert.equal(tickets.length, 1);
  const [ticket] = tickets;
  assert.equal(ticket.holdId, holdId);
  assert.equal(ticket.showId, 'show_default');
  assert.equal(ticket.bookingReference, payment.body.bookingReference);
  assert.equal(ticket.paymentStatus, 'PAID');
  assert.equal(ticket.simulatedPayment, true);
  assert.equal(ticket.totalPaise, totalPaise);
  assert.deepEqual(ticket.seatIds, seatIds);
  assert.deepEqual(ticket.seats.map((seat) => seat.pricePaise), [500000, 300000, 150000]);
  assert.deepEqual(ticket.seats.map((seat) => seat.ticketCode), payment.body.ticketCodes);
  assert.equal(ticket.event.id, 'evt_aurora_pulse');
  assert.equal(ticket.show.venue.city, 'Mumbai');
  assert.equal(ticket.paymentReference, payment.body.paymentReference);
  assert.ok(Number.isSafeInteger(ticket.createdAt) && ticket.createdAt >= serverTime);

  await restart();
  assert.deepEqual(await history(), tickets);
  const single = await client.api('GET', `/api/bookings/mine/${holdId}`, { user });
  assert.equal(single.status, 200);
  assert.deepEqual(single.body.booking, ticket);
  assert.equal((await client.getSeats(user)).body.seats[0].status, 'SOLD');
  const replay = await client.pay(user, holdId, key);
  assert.deepEqual(replay.body, payment.body);
  assert.equal(replay.headers.get('idempotent-replay'), 'true');
  return '402 then 200, refs, tickets, 950000 paise and restart persistence';
}

async function testLockWaitExpiry(client, pool) {
  const hold = await client.hold(client.users[2], ['A3']);
  assert.equal(hold.status, 201);
  const blocker = await pool.connect();
  let pending;
  try {
    await blocker.query('BEGIN');
    await blocker.query("SELECT id FROM seats WHERE show_id = 'show_default' AND id = 'A3' FOR UPDATE");
    pending = client.pay(client.users[2], hold.body.holdId);
    let waiting = false;
    for (let i = 0; i < 40 && !waiting; i++) {
      await sleep(25);
      const { rows: [row] } = await blocker.query(`
        SELECT EXISTS (
          SELECT 1 FROM pg_locks WHERE NOT granted
          AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
        ) AS waiting
      `);
      waiting = row.waiting;
    }
    assert.ok(waiting, 'payment was not observed waiting for the locked seat');
    await sleep(hold.body.expiresAt - hold.body.serverTime + 100);
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
  }
  assert.equal((await pending).status, 410);
  assert.equal((await client.getSeats()).body.seats.find((s) => s.id === 'A3').status, 'AVAILABLE');
  return 'expiry checked after acquiring locks';
}

async function testPaymentRelease(client) {
  const ids = ['B2', 'B1'];
  const user = client.users[3];
  const hold = await client.hold(user, ids);
  assert.equal(hold.status, 201);
  const { holdId } = hold.body;
  const [pay, release] = await Promise.all([client.pay(user, holdId), client.cancel(user, holdId)]);
  const paid = pay.status === 200;
  assert.deepEqual([pay.status, release.status], paid ? [200, 409] : [410, 200]);
  const seats = (await client.getSeats()).body.seats.filter((s) => ids.includes(s.id));
  assert.equal(seats.length, 2);
  assert.ok(seats.every((s) => s.status === (paid ? 'SOLD' : 'AVAILABLE')));
  assert.equal((await client.getStats()).body.ok, true);
  return 'one outcome for both seats';
}

async function testEventsAndReset(client, pool) {
  const reset = () => client.api('POST', '/api/reset', { user: client.admin });
  assert.equal((await reset()).status, 200);
  const suggestion = await client.api('GET', '/api/seats/suggest?count=4');
  assert.deepEqual(suggestion.body, {
    showId: 'show_default', seatIds: ['E24', 'E25', 'E26', 'E27'], row: 'E', totalPaise: 1200000,
  });

  const stream = await fetch(client.baseUrl + '/api/events', { signal: AbortSignal.timeout(10000) });
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  async function event() {
    while (!buffer.includes('\n\n')) {
      const { value, done } = await reader.read();
      assert.ok(!done, 'SSE closed unexpectedly');
      buffer += value;
    }
    const end = buffer.indexOf('\n\n');
    const frame = buffer.slice(0, end);
    buffer = buffer.slice(end + 2);
    return frame;
  }

  try {
    const initialVersion = Number((await event()).match(/version=(\d+)/)[1]);
    const reserve = () => client.hold(client.users[0], suggestion.body.seatIds, 'force-rollback');
    await pool.query(`
      ALTER TABLE idempotency_keys ADD CONSTRAINT reject_test_key CHECK (key <> 'force-rollback')
    `);
    try {
      assert.equal((await reserve()).status, 500);
      assert.equal((await client.getStats()).body.holds.active, 0);
    } finally {
      await pool.query('ALTER TABLE idempotency_keys DROP CONSTRAINT reject_test_key');
    }
    const held = await reserve();
    assert.equal(held.status, 201);
    assert.deepEqual(JSON.parse((await event()).slice(6)), {
      type: 'seats-changed', showId: 'show_default', version: initialVersion + 1,
    });
    assert.equal((await reserve()).headers.get('idempotent-replay'), 'true');
    const metrics = (await client.api('GET', '/api/metrics', { user: client.admin })).body;
    assert.equal(metrics.sseClients, 1);
    assert.equal(metrics.oversell, 0);
    assert.equal(metrics.integrityOk, true);
    assert.deepEqual((await reset()).body, { ok: true, seats: 1220, defaultShowSeats: 500 });
    assert.equal(JSON.parse((await event()).slice(6)).version, initialVersion + 2);
    assert.equal((await client.getStats()).body.seats.available, 1220);
    assert.equal((await pool.query('SELECT count(*) AS n FROM idempotency_keys')).rows[0].n, 0);
  } finally {
    await reader.cancel();
  }
  return 'forced failure rolled back, no replay event';
}

module.exports = { testPaymentHistory, testLockWaitExpiry, testPaymentRelease, testEventsAndReset };
