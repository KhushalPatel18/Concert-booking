const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const assert = require('node:assert/strict');
const { createTestDatabase } = require('./test-database');
const path = require('path');

const {
  testPaymentHistory, testLockWaitExpiry, testPaymentRelease, testEventsAndReset,
} = require('./postgres-tests');

const ROOT_DIR = path.resolve(__dirname, '..');
const SERVER_ENTRY = path.join(ROOT_DIR, 'server', 'index.js');
const REPORT_PATH = path.join(ROOT_DIR, 'docs', 'concurrency-test-output.txt');

// Leave headroom for the 200-way race and the 500-reader burst on slower hosts.
const HOLD_TTL_SECONDS = 8;
const USERS = ['user1', 'user2', 'user3', 'user4', 'user5'];

// Seeded PRNG (mulberry32) so overlapping multi-seat hold tests are reproducible.
function createRng(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripAnsi(text) {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

async function waitForHealth(baseUrl, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        const body = await res.json();
        if (body && body.ok) {
          return body;
        }
      }
    } catch {
      // Server not listening yet.
    }
    await sleep(50);
  }
  throw new Error(`Server did not become healthy within ${timeoutMs} ms`);
}

function stopChild(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore if already dead.
      }
      resolve();
    }, 3000);

    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });

    try {
      child.kill();
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

function createClient(baseUrl) {
  async function api(method, apiPath, { user, key, body } = {}) {
    const headers = {};
    if (user !== undefined && user !== null) {
      headers['X-User-Id'] = user;
    }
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

  function hold(user, seatIds, key = crypto.randomUUID()) {
    return api('POST', '/api/holds', {
      user,
      key,
      body: { seatIds },
    });
  }

  function pay(user, holdId, key = crypto.randomUUID(), body = {}) {
    return api('POST', `/api/holds/${holdId}/pay`, {
      user,
      key,
      body,
    });
  }

  function cancel(user, holdId, key = crypto.randomUUID()) {
    return api('DELETE', `/api/holds/${holdId}`, {
      user,
      key,
    });
  }

  function getSeats(user) {
    return api('GET', '/api/seats', { user });
  }

  function getStats() {
    return api('GET', '/api/stats');
  }

  return { baseUrl, api, hold, pay, cancel, getSeats, getStats };
}

function createTestRunner() {
  const lines = [];
  const useColor = Boolean(process.stdout.isTTY);

  function log(line = '') {
    lines.push(stripAnsi(line));
    console.log(line);
  }

  function colorize(text, code) {
    return useColor ? `\x1b[${code}m${text}\x1b[0m` : text;
  }

  async function runTest(index, total, label, fn) {
    const failures = [];
    function check(condition, message, expected, actual) {
      if (!condition) {
        const detail =
          expected !== undefined || actual !== undefined
            ? `${message} (expected: ${JSON.stringify(expected)}, actual: ${JSON.stringify(actual)})`
            : message;
        failures.push(detail);
      }
    }

    const started = Date.now();
    let summary = '';
    try {
      summary = (await fn(check)) || '';
    } catch (err) {
      failures.push(`Unhandled exception: ${err.stack || err.message}`);
    }
    const elapsedMs = Date.now() - started;

    const prefix = `[${index}/${total}] ${label}`;
    const dots = '.'.repeat(Math.max(2, 49 - prefix.length));
    const passed = failures.length === 0;
    const badge = passed ? colorize('PASS', '32') : colorize('FAIL', '31');
    const detailText = summary ? ` (${summary}, ${elapsedMs} ms)` : ` (${elapsedMs} ms)`;
    log(`${prefix} ${dots} ${badge}${detailText}`);

    if (!passed) {
      for (const failure of failures) {
        log(`      - ${failure}`);
      }
    }

    return passed;
  }

  return {
    log,
    runTest,
    getPlainReport: () => `${lines.join('\n')}\n`,
  };
}

/**
 * Test 1: 200 concurrent requests hold the SAME seat, exactly 1 wins.
 * Invariant: PostgreSQL row locking guarantees mutual exclusion on a single seat.
 */
async function testSingleSeatContention(client, allSeats, check) {
  const targetSeat = allSeats[99].id; // 100th seat (B50)
  const statsBefore = await client.getStats();
  check(statsBefore.status === 200, 'stats before Test 1 returned 200', 200, statsBefore.status);
  const activeBefore = statsBefore.body.holds.active;

  // Only 5 user ids exist (user1..user5), so 200 concurrent requests are distributed
  // round-robin over user1..user5, each with its own unique Idempotency-Key.
  const requests = Array.from({ length: 200 }, (_, i) => ({
    user: USERS[i % USERS.length],
    key: crypto.randomUUID(),
  }));

  const responses = await Promise.all(
    requests.map((r) => client.hold(r.user, [targetSeat], r.key))
  );

  const winners = [];
  const seatTaken = [];
  const unexpected = [];

  responses.forEach((res, i) => {
    if (res.status === 201) {
      winners.push({ user: requests[i].user, res });
    } else if (res.status === 409 && res.body?.error?.code === 'SEAT_TAKEN') {
      seatTaken.push(res);
    } else {
      unexpected.push({ status: res.status, body: res.body });
    }
  });

  check(winners.length === 1, 'exactly 1 winner among 200 concurrent holds', 1, winners.length);
  check(seatTaken.length === 199, 'exactly 199 SEAT_TAKEN rejections', 199, seatTaken.length);
  check(unexpected.length === 0, 'no unexpected HTTP statuses', 0, unexpected);

  if (winners.length === 1) {
    const winnerUser = winners[0].user;
    for (const u of USERS) {
      const seatsRes = await client.getSeats(u);
      check(seatsRes.status === 200, `GET /api/seats for ${u} returned 200`, 200, seatsRes.status);
      const seat = seatsRes.body.seats.find((s) => s.id === targetSeat);
      check(seat && seat.status === 'HELD', `seat ${targetSeat} is HELD`, 'HELD', seat?.status);
      const expectedMine = u === winnerUser;
      check(
        seat && seat.mine === expectedMine,
        `seat ${targetSeat} mine flag for ${u}`,
        expectedMine,
        seat?.mine
      );
    }
  }

  const statsAfter = await client.getStats();
  const activeDelta = statsAfter.body.holds.active - activeBefore;
  check(activeDelta === 1, 'exactly 1 new ACTIVE hold created', 1, activeDelta);

  // Release the winning hold so all seats return cleanly for later checks.
  if (winners.length === 1) {
    const cancelRes = await client.cancel(winners[0].user, winners[0].res.body.holdId);
    check(cancelRes.status === 200, 'cleanup cancel of Test 1 hold', 200, cancelRes.status);
  }

  return `${winners.length} winner, ${seatTaken.length} SEAT_TAKEN`;
}

/**
 * Test 2: Overlapping multi-seat holds leave no partial locks.
 * Invariant: hold creation is all-or-nothing across all requested seats.
 */
async function testOverlappingMultiSeatHolds(client, allSeats, rng, check) {
  const pool = allSeats.slice(200, 212).map((s) => s.id); // 12 seats (E1..E12)
  const poolSet = new Set(pool);

  const requests = Array.from({ length: 100 }, (_, i) => {
    const count = 3 + Math.floor(rng() * 4); // 3 to 6 seats
    const copy = [...pool];
    for (let j = copy.length - 1; j > 0; j -= 1) {
      const k = Math.floor(rng() * (j + 1));
      [copy[j], copy[k]] = [copy[k], copy[j]];
    }
    return {
      user: USERS[i % USERS.length],
      seatIds: copy.slice(0, count),
      key: crypto.randomUUID(),
    };
  });

  const responses = await Promise.all(
    requests.map((r) => client.hold(r.user, r.seatIds, r.key))
  );

  const succeeded = [];
  const failed = [];
  const unexpected = [];

  responses.forEach((res, i) => {
    if (res.status === 201) {
      succeeded.push({ user: requests[i].user, holdId: res.body.holdId, seatIds: res.body.seatIds });
    } else if (res.status === 409 && res.body?.error?.code === 'SEAT_TAKEN') {
      failed.push(res);
    } else {
      unexpected.push({ status: res.status, body: res.body });
    }
  });

  check(unexpected.length === 0, 'all rejections are 409 SEAT_TAKEN', 0, unexpected);
  check(succeeded.length >= 1, 'at least 1 overlapping hold succeeded', '>= 1', succeeded.length);
  check(failed.length >= 1, 'at least 1 overlapping hold failed', '>= 1', failed.length);

  // Verify successful holds are pairwise disjoint.
  const unionSeats = new Set();
  let totalSeatsAcrossSuccessful = 0;
  for (const h of succeeded) {
    for (const s of h.seatIds) {
      check(!unionSeats.has(s), `seat ${s} appears in at most one successful hold`, false, true);
      unionSeats.add(s);
      totalSeatsAcrossSuccessful += 1;
    }
  }

  // Verify GET /api/seats matches the union of successful holds exactly (no partial locks).
  const seatsRes = await client.getSeats();
  check(seatsRes.status === 200, 'GET /api/seats returned 200', 200, seatsRes.status);
  const heldInPool = seatsRes.body.seats
    .filter((s) => poolSet.has(s.id) && s.status === 'HELD')
    .map((s) => s.id);

  check(
    heldInPool.length === totalSeatsAcrossSuccessful,
    'HELD seat count in pool equals total seats across successful holds',
    totalSeatsAcrossSuccessful,
    heldInPool.length
  );

  const heldSet = new Set(heldInPool);
  const sameSet =
    heldSet.size === unionSeats.size && [...unionSeats].every((id) => heldSet.has(id));
  check(
    sameSet,
    'set of HELD seats in pool equals union of successful hold seats',
    [...unionSeats].sort(),
    [...heldSet].sort()
  );

  // Cancel all successful holds and confirm entire pool returns to AVAILABLE.
  const cancelResponses = await Promise.all(
    succeeded.map((h) => client.cancel(h.user, h.holdId))
  );
  for (const cr of cancelResponses) {
    check(cr.status === 200, 'cancel successful hold returns 200', 200, cr.status);
  }

  const afterCancelSeats = await client.getSeats();
  const stillLocked = afterCancelSeats.body.seats.filter(
    (s) => poolSet.has(s.id) && s.status !== 'AVAILABLE'
  );
  check(
    stillLocked.length === 0,
    'entire pool returns to AVAILABLE after cancelling holds',
    0,
    stillLocked.map((s) => ({ id: s.id, status: s.status }))
  );

  return `${succeeded.length} succeeded, ${failed.length} rejected, 0 partial locks`;
}

/**
 * Test 3: Expiry frees the seat immediately, expired pay returns 410, and sweeper cleans up.
 * Invariant: expiry is enforced against server time before and independently of the sweeper.
 */
async function testExpiryAndSweeper(client, allSeats, state, check, pool) {
  const seat300 = allSeats[299].id; // 300th seat (F50)
  const seat301 = allSeats[300].id; // 301st seat (G1)

  const hold1 = await client.hold('user1', [seat300]);
  check(hold1.status === 201, `user1 hold on ${seat300} returns 201`, 201, hold1.status);

  // Force the sweeper to skip this hold, even if the test overlaps a tick.
  const blocker = await pool.connect();
  let hold2;
  try {
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM holds WHERE id = $1 FOR UPDATE', [hold1.body.holdId]);
    const cached = (await client.getSeats()).body;
    assert.equal(cached.seats.find((seat) => seat.id === seat300).status, 'HELD');
    await sleep(hold1.body.expiresAt - cached.serverTime + 150);
    const seatsAfterExpiry = await client.getSeats();
    const s300 = seatsAfterExpiry.body.seats.find((s) => s.id === seat300);
    check(s300?.status === 'AVAILABLE', 'expired seat available before sweep', 'AVAILABLE', s300?.status);
    hold2 = await client.hold('user2', [seat300]);
    check(hold2.status === 201, 'can re-hold before sweep', 201, hold2.status);
    check((await client.getStats()).body.ok, 'stale hold membership is historical');
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
  }

  // user1 paying the original expired hold returns 410 HOLD_EXPIRED.
  const expiredPay = await client.pay('user1', hold1.body.holdId);
  check(expiredPay.status === 410, 'paying expired hold returns 410', 410, expiredPay.status);
  check(
    expiredPay.body?.error?.code === 'HOLD_EXPIRED',
    'paying expired hold returns HOLD_EXPIRED',
    'HOLD_EXPIRED',
    expiredPay.body?.error?.code
  );

  // user2 pays their hold -> 200; seat 300 ends up SOLD to user2 only.
  const user2Pay = await client.pay('user2', hold2.body.holdId);
  check(user2Pay.status === 200, 'user2 pay returns 200', 200, user2Pay.status);
  if (user2Pay.status === 200) {
    state.soldSeatsCount += user2Pay.body.seatIds.length;
  }

  // Sweeper path: hold seat 301, wait for expiry + 6s so the 5s sweeper runs.
  const statsBeforeSweep = await client.getStats();
  const expiredBefore = statsBeforeSweep.body.holds.expired;

  const hold3 = await client.hold('user1', [seat301]);
  check(hold3.status === 201, `user1 hold on ${seat301} returns 201`, 201, hold3.status);

  const sweepWaitMs = Math.max(0, hold3.body.expiresAt - hold3.body.serverTime + 6000);
  await sleep(sweepWaitMs);

  const seatsAfterSweep = await client.getSeats();
  const s301 = seatsAfterSweep.body.seats.find((s) => s.id === seat301);
  check(
    s301 && s301.status === 'AVAILABLE',
    `swept seat ${seat301} is AVAILABLE`,
    'AVAILABLE',
    s301?.status
  );

  const statsAfterSweep = await client.getStats();
  check(
    statsAfterSweep.body.holds.expired > expiredBefore,
    'holds.expired increased after sweeper ran',
    `> ${expiredBefore}`,
    statsAfterSweep.body.holds.expired
  );

  const { rows: [swept] } = await pool.query(`
    SELECT h.status AS hold_status, s.status AS seat_status FROM holds h
    JOIN hold_seats hs ON hs.hold_id = h.id JOIN seats s ON s.id = hs.seat_id
    WHERE h.id = $1
  `, [hold3.body.holdId]);
  check(swept.hold_status === 'EXPIRED' && swept.seat_status === 'AVAILABLE',
    'sweeper physically cleared the expired seat', 'EXPIRED / AVAILABLE', swept);
  return 'expired immediate + 410 + sweeper verified';
}

/**
 * Test 4: Same idempotency key sent 20 times in parallel gives 1 booking.
 * Invariant: idempotency lookup, business logic, and key storage execute atomically.
 */
async function testParallelIdempotency(client, allSeats, state, check) {
  const seat400 = allSeats[399].id; // 400th seat (H50)
  const seat401 = allSeats[400].id; // 401st seat (I1)
  const seat402 = allSeats[401].id; // 402nd seat (I2)

  // Part A: 20 parallel holds with the SAME key and SAME body.
  const statsBeforeHold = await client.getStats();
  const activeBefore = statsBeforeHold.body.holds.active;
  const holdKey = crypto.randomUUID();

  const holdResponses = await Promise.all(
    Array.from({ length: 20 }, () => client.hold('user1', [seat400, seat401], holdKey))
  );

  const holdIds = new Set();
  let holdOriginalCount = 0;
  let holdReplayCount = 0;

  for (const res of holdResponses) {
    check(res.status === 201, 'parallel idempotent hold status is 201', 201, res.status);
    if (res.body?.holdId) {
      holdIds.add(res.body.holdId);
    }
    if (res.headers.get('idempotent-replay') === 'true') {
      holdReplayCount += 1;
    } else {
      holdOriginalCount += 1;
    }
  }

  check(holdIds.size === 1, 'all 20 hold responses share 1 identical holdId', 1, holdIds.size);
  check(holdOriginalCount === 1, 'exactly 1 hold response lacks Idempotent-Replay', 1, holdOriginalCount);
  check(holdReplayCount === 19, 'exactly 19 hold responses have Idempotent-Replay: true', 19, holdReplayCount);

  const statsAfterHold = await client.getStats();
  check(
    statsAfterHold.body.holds.active - activeBefore === 1,
    'only 1 ACTIVE hold created for 20 parallel idempotent holds',
    1,
    statsAfterHold.body.holds.active - activeBefore
  );

  // Part B: 20 parallel pay requests with the SAME key.
  const [targetHoldId] = [...holdIds];
  const bookingsBefore = statsAfterHold.body.bookings.count;
  const payKey = crypto.randomUUID();

  const payResponses = await Promise.all(
    Array.from({ length: 20 }, () => client.pay('user1', targetHoldId, payKey))
  );

  const payBodies = new Set();
  let payOriginalCount = 0;
  let payReplayCount = 0;

  for (const res of payResponses) {
    check(res.status === 200, 'parallel idempotent pay status is 200', 200, res.status);
    payBodies.add(JSON.stringify(res.body));
    if (res.headers.get('idempotent-replay') === 'true') {
      payReplayCount += 1;
    } else {
      payOriginalCount += 1;
    }
  }

  check(payBodies.size === 1, 'all 20 pay responses have identical bodies', 1, payBodies.size);
  check(payOriginalCount === 1, 'exactly 1 pay response lacks Idempotent-Replay', 1, payOriginalCount);
  check(payReplayCount === 19, 'exactly 19 pay responses have Idempotent-Replay: true', 19, payReplayCount);

  const statsAfterPay = await client.getStats();
  const bookingsDelta = statsAfterPay.body.bookings.count - bookingsBefore;
  check(bookingsDelta === 2, 'bookings.count increased by exactly 2 (not 40)', 2, bookingsDelta);
  state.soldSeatsCount += 2;

  // Part C: Reuse same hold key with a different body ([seat402]) -> 422 IDEMPOTENCY_KEY_REUSED.
  const misuseRes = await client.hold('user1', [seat402], holdKey);
  check(misuseRes.status === 422, 'reused key with different body returns 422', 422, misuseRes.status);
  check(
    misuseRes.body?.error?.code === 'IDEMPOTENCY_KEY_REUSED',
    'error code is IDEMPOTENCY_KEY_REUSED',
    'IDEMPOTENCY_KEY_REUSED',
    misuseRes.body?.error?.code
  );

  const seatsAfterMisuse = await client.getSeats();
  const s402 = seatsAfterMisuse.body.seats.find((s) => s.id === seat402);
  check(
    s402 && s402.status === 'AVAILABLE',
    `seat ${seat402} remains AVAILABLE after key misuse`,
    'AVAILABLE',
    s402?.status
  );

  const reordered = await client.hold('user1', [seat401, seat400], holdKey);
  assert.deepEqual(reordered.body, holdResponses[0].body);
  assert.equal(reordered.headers.get('idempotent-replay'), 'true');

  // Two different payloads race to claim a previously unused key.
  const sharedKey = crypto.randomUUID();
  const competing = await Promise.all([
    client.hold('user4', ['D1'], sharedKey),
    client.hold('user4', ['D2'], sharedKey),
  ]);
  assert.deepEqual(competing.map((res) => res.status).sort(), [201, 422]);
  const winner = competing.find((res) => res.status === 201);
  const contenderSeats = (await client.getSeats('user4')).body.seats.filter(
    (seat) => ['D1', 'D2'].includes(seat.id) && seat.status === 'HELD'
  );
  assert.deepEqual(contenderSeats.map((seat) => seat.id), winner.body.seatIds);
  assert.equal((await client.cancel('user4', winner.body.holdId)).status, 200);

  return '20x hold + 20x pay = 1 payment, 422 on reuse';
}

/**
 * Test 5: Double pay on one hold is rejected (sequential, parallel, and non-owner).
 * Invariant: a hold can be paid at most once and only by its owner.
 */
async function testDoublePayAndOwnership(client, allSeats, state, check) {
  const seat500 = allSeats[497].id; // J48
  const seat501 = allSeats[498].id; // J49
  const seat502 = allSeats[499].id; // J50

  // Sequential double pay.
  const holdA = await client.hold('user1', [seat500]);
  check(holdA.status === 201, `hold on ${seat500} returns 201`, 201, holdA.status);

  const payA1 = await client.pay('user1', holdA.body.holdId);
  check(payA1.status === 200, `first pay on ${seat500} returns 200`, 200, payA1.status);
  if (payA1.status === 200) {
    state.soldSeatsCount += payA1.body.seatIds.length;
  }

  const payA2 = await client.pay('user1', holdA.body.holdId);
  check(payA2.status === 409, 'sequential second pay returns 409', 409, payA2.status);
  check(
    payA2.body?.error?.code === 'HOLD_ALREADY_PAID',
    'sequential second pay code is HOLD_ALREADY_PAID',
    'HOLD_ALREADY_PAID',
    payA2.body?.error?.code
  );

  // 10 parallel pay requests on one hold, each with a DIFFERENT Idempotency-Key.
  const holdB = await client.hold('user1', [seat501]);
  check(holdB.status === 201, `hold on ${seat501} returns 201`, 201, holdB.status);

  const bookingsBeforeB = (await client.getStats()).body.bookings.count;
  const parallelPays = await Promise.all(
    Array.from({ length: 10 }, () => client.pay('user1', holdB.body.holdId, crypto.randomUUID()))
  );

  let okCount = 0;
  let alreadyPaidCount = 0;
  let otherCount = 0;

  for (const res of parallelPays) {
    if (res.status === 200) {
      okCount += 1;
    } else if (res.status === 409 && res.body?.error?.code === 'HOLD_ALREADY_PAID') {
      alreadyPaidCount += 1;
    } else {
      otherCount += 1;
    }
  }

  check(okCount === 1, 'exactly one 200 among 10 parallel pays', 1, okCount);
  check(alreadyPaidCount === 9, 'exactly nine 409 HOLD_ALREADY_PAID', 9, alreadyPaidCount);
  check(otherCount === 0, 'no unexpected statuses in parallel pays', 0, otherCount);
  if (okCount === 1) {
    state.soldSeatsCount += 1;
  }

  const bookingsAfterB = (await client.getStats()).body.bookings.count;
  check(
    bookingsAfterB - bookingsBeforeB === 1,
    `exactly 1 booking created for ${seat501}`,
    1,
    bookingsAfterB - bookingsBeforeB
  );

  // Non-owner pay attempt -> 403 NOT_HOLD_OWNER and hold stays ACTIVE.
  const holdC = await client.hold('user1', [seat502]);
  check(holdC.status === 201, `hold on ${seat502} returns 201`, 201, holdC.status);

  const nonOwnerPay = await client.pay('user2', holdC.body.holdId);
  check(nonOwnerPay.status === 403, 'non-owner pay returns 403', 403, nonOwnerPay.status);
  check(
    nonOwnerPay.body?.error?.code === 'NOT_HOLD_OWNER',
    'non-owner pay code is NOT_HOLD_OWNER',
    'NOT_HOLD_OWNER',
    nonOwnerPay.body?.error?.code
  );

  const user1Seats = await client.getSeats('user1');
  const s502 = user1Seats.body.seats.find((s) => s.id === seat502);
  check(
    s502 && s502.status === 'HELD' && s502.mine === true,
    `seat ${seat502} remains HELD for user1 after non-owner pay attempt`,
    { status: 'HELD', mine: true },
    { status: s502?.status, mine: s502?.mine }
  );

  // Cancel holdC so no stray active hold remains before final check (optional; both are valid).
  const cancelC = await client.cancel('user1', holdC.body.holdId);
  check(cancelC.status === 200, `cleanup cancel of ${seat502} hold returns 200`, 200, cancelC.status);

  return '1 winner, 9 HOLD_ALREADY_PAID, 403 NOT_HOLD_OWNER';
}

/**
 * Test 6: Final integrity check against both /api/stats and direct PostgreSQL inspection.
 * Invariant: server stats, test-side tally, and PostgreSQL UNIQUE constraint all agree.
 */
async function testFinalIntegrity(client, pool, state, check) {
  const statsRes = await client.getStats();
  check(statsRes.status === 200, 'GET /api/stats returns 200', 200, statsRes.status);

  const stats = statsRes.body;
  check(stats.ok === true, 'stats.ok is true', true, stats.ok);
  check(
    Array.isArray(stats.violations) && stats.violations.length === 0,
    'stats.violations is empty',
    [],
    stats.violations
  );
  check(
    stats.seats.sold === stats.bookings.count,
    'stats.seats.sold equals stats.bookings.count',
    stats.bookings.count,
    stats.seats.sold
  );
  check(
    stats.bookings.count === state.soldSeatsCount,
    'server bookings count matches independent test tally',
    state.soldSeatsCount,
    stats.bookings.count
  );

  const { rows: duplicates } = await pool.query(
    'SELECT seat_id FROM bookings GROUP BY seat_id HAVING count(*) > 1'
  );
  check(duplicates.length === 0, 'no seat has > 1 booking in PostgreSQL', 0, duplicates);
  const { rowCount } = await pool.query(`
    SELECT 1 FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attname = 'seat_id'
    WHERE c.conrelid = 'bookings'::regclass AND c.contype = 'u'
      AND c.conkey = ARRAY[a.attnum]
  `);
  check(rowCount === 1, 'UNIQUE constraint exists on bookings.seat_id', 1, rowCount);

  return `${stats.bookings.count} bookings verified, 0 violations`;
}

/**
 * Test 7: 500 parallel GETs return consistent cached data and ETag; expired hold is never shown HELD.
 * Invariant: version+expiry-bounded seat cache never serves stale HELD state after expiry.
 */
async function testSeatMapCacheAndETag(client, allSeats, check) {
  const targetSeat = allSeats[450].id; // J1

  const holdRes = await client.hold('user1', [targetSeat]);
  check(holdRes.status === 201, `hold on ${targetSeat} returns 201`, 201, holdRes.status);

  const firstGet = await client.getSeats('user2');
  check(firstGet.status === 200, 'initial GET /api/seats returns 200', 200, firstGet.status);
  const etag = firstGet.headers.get('etag');
  check(Boolean(etag), 'GET /api/seats returns an ETag header', true, Boolean(etag));

  const conditionalGet = await client.api('GET', '/api/seats', {
    user: 'user2',
    body: undefined,
  });
  check(conditionalGet.status === 200, 'unconditional GET returns 200', 200, conditionalGet.status);

  // Explicit If-None-Match check -> 304 Not Modified.
  const baseUrl = client.baseUrl;
  const notModifiedRes = await fetch(`${baseUrl}/api/seats`, {
    headers: { 'X-User-Id': 'user2', 'If-None-Match': etag },
  });
  check(notModifiedRes.status === 304, 'If-None-Match returns 304', 304, notModifiedRes.status);

  // 500 parallel GET /api/seats requests must all see identical ETag and HELD status for J1.
  const parallelGets = await Promise.all(
    Array.from({ length: 500 }, () => client.getSeats('user2'))
  );

  const etags = new Set();
  const payloads = new Set();
  let non200 = 0;

  for (const res of parallelGets) {
    if (res.status !== 200) {
      non200 += 1;
      continue;
    }
    etags.add(res.headers.get('etag'));
    payloads.add(JSON.stringify(res.body.seats));
  }

  check(non200 === 0, 'all 500 parallel GETs return 200', 0, non200);
  check(etags.size === 1 && etags.has(etag), 'all 500 parallel GETs share identical ETag', [etag], [...etags]);
  check(payloads.size === 1, 'all 500 parallel GETs return identical seats payload', 1, payloads.size);

  // Test 3 separately blocks the sweeper. Here check the cached ETag across expiry.
  const waitMs = Math.max(0, holdRes.body.expiresAt - holdRes.body.serverTime + 300);
  await sleep(waitMs);

  const afterExpiryRes = await fetch(`${baseUrl}/api/seats`, {
    headers: { 'X-User-Id': 'user2', 'If-None-Match': etag },
  });
  check(
    afterExpiryRes.status === 200,
    'after expiry, old ETag does not return 304',
    200,
    afterExpiryRes.status
  );
  const newEtag = afterExpiryRes.headers.get('etag');
  check(newEtag && newEtag !== etag, 'after expiry, ETag changes', `!= ${etag}`, newEtag);

  const afterBody = await afterExpiryRes.json();
  const seatAfter = afterBody.seats.find((s) => s.id === targetSeat);
  check(
    seatAfter && seatAfter.status === 'AVAILABLE',
    `expired hold on ${targetSeat} is immediately AVAILABLE through cache`,
    'AVAILABLE',
    seatAfter?.status
  );

  return '500 parallel GETs consistent, 304 ETag + expiry invalidation verified';
}

async function main() {
  const seed = Number.parseInt(process.env.TEST_SEED || '', 10) || (Date.now() % 1000000);
  const rng = createRng(seed);

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const { pool, cleanup: cleanupDatabase } = await createTestDatabase();
  let child = null;
  let cleaningUp = false;

  async function cleanup() {
    if (cleaningUp) return;
    cleaningUp = true;
    await stopChild(child);
    await cleanupDatabase();
  }

  process.on('SIGINT', async () => {
    await cleanup();
    process.exit(130);
  });

  const runner = createTestRunner();
  let allPassed = false;

  async function startServer() {
    child = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: String(port),
        NODE_ENV: 'test',
        SWEEP_INTERVAL_SECONDS: '5',
        HOLD_TTL_SECONDS: String(HOLD_TTL_SECONDS),
        // Raise rate limits for the stress suite (200 parallel writes + 500 parallel reads).
        RATE_LIMIT_READ_MAX: '5000',
        RATE_LIMIT_WRITE_MAX: '5000',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderrBuf = '';
    child.stdout.resume();
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString();
    });

    child.once('exit', (code) => {
      if (!cleaningUp && code !== 0 && code !== null) {
        console.error(`Server exited unexpectedly with code ${code}: ${stderrBuf}`);
      }
    });

    const health = await waitForHealth(baseUrl, 15000);
    assert.equal(health.dbPath, 'postgresql');
    assert.equal(health.seats, 500);
  }

  async function restart() {
    await stopChild(child);
    await startServer();
  }

  try {
    await startServer();
    const client = createClient(baseUrl);
    const initialSeatsRes = await client.getSeats();
    if (initialSeatsRes.status !== 200 || initialSeatsRes.body.seats.length !== 500) {
      throw new Error(`Expected 500 seeded seats, got status=${initialSeatsRes.status}`);
    }
    const allSeats = initialSeatsRes.body.seats;

    runner.log(
      `Concurrency test suite  (server: http://localhost:${port}, HOLD_TTL_SECONDS=${HOLD_TTL_SECONDS}, seed=${seed})`
    );
    runner.log('');

    const state = { soldSeatsCount: 0 };
    const results = [];

    const totalTests = 11;
    results.push(
      await runner.runTest(1, totalTests, '200 concurrent holds on one seat', (check) =>
        testSingleSeatContention(client, allSeats, check)
      )
    );
    results.push(
      await runner.runTest(2, totalTests, 'Overlapping multi-seat holds', (check) =>
        testOverlappingMultiSeatHolds(client, allSeats, rng, check)
      )
    );
    results.push(
      await runner.runTest(3, totalTests, 'Expiry frees seat and 410 on pay', (check) =>
        testExpiryAndSweeper(client, allSeats, state, check, pool)
      )
    );
    results.push(
      await runner.runTest(4, totalTests, 'Parallel idempotency key (20x)', (check) =>
        testParallelIdempotency(client, allSeats, state, check)
      )
    );
    results.push(
      await runner.runTest(5, totalTests, 'Double pay & ownership checks', (check) =>
        testDoublePayAndOwnership(client, allSeats, state, check)
      )
    );
    results.push(
      await runner.runTest(6, totalTests, 'Final integrity check', (check) =>
        testFinalIntegrity(client, pool, state, check)
      )
    );
    results.push(
      await runner.runTest(7, totalTests, '500 parallel GETs, ETag & cache expiry', (check) =>
        testSeatMapCacheAndETag(client, allSeats, check)
      )
    );

    results.push(
      await runner.runTest(8, totalTests, 'Payment, history & restart', () =>
        testPaymentHistory(client, restart, HOLD_TTL_SECONDS)
      )
    );
    results.push(
      await runner.runTest(9, totalTests, 'Payment blocked past expiry', () =>
        testLockWaitExpiry(client, pool)
      )
    );
    results.push(
      await runner.runTest(10, totalTests, 'Concurrent payment and release', () =>
        testPaymentRelease(client)
      )
    );
    results.push(
      await runner.runTest(11, totalTests, 'Rollback, SSE, finder, metrics & reset', () =>
        testEventsAndReset(client, pool)
      )
    );

    const passCount = results.filter(Boolean).length;
    runner.log('');
    runner.log(`${passCount}/${totalTests} passed`);

    fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
    fs.writeFileSync(REPORT_PATH, runner.getPlainReport(), 'utf8');

    allPassed = passCount === totalTests;
  } finally {
    await cleanup();
  }

  process.exit(allPassed ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
