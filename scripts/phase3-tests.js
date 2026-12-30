const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const SHOW_A = 'show_monsoon_ragas_1';
const SHOW_B = 'show_velvet_riot_1';

async function testMatchingSeatsAcrossShows(client) {
  const userA = client.users[10];
  const userB = client.users[11];

  const [holdA, holdB] = await Promise.all([
    client.holdInShow(userA, SHOW_A, ['A1']),
    client.holdInShow(userB, SHOW_B, ['A1']),
  ]);
  assert.equal(holdA.status, 201);
  assert.equal(holdB.status, 201);
  assert.equal(holdA.body.showId, SHOW_A);
  assert.equal(holdB.body.showId, SHOW_B);

  // Reusing same idempotency key across a different show must return 422.
  const crossKey = crypto.randomUUID();
  const h1 = await client.holdInShow(userA, SHOW_A, ['A2'], crossKey);
  assert.equal(h1.status, 409); // already holds A1 in SHOW_A
  const h2 = await client.holdInShow(userA, SHOW_B, ['A2'], crossKey);
  assert.equal(h2.status, 422);
  assert.equal(h2.body.error.code, 'IDEMPOTENCY_KEY_REUSED');

  const [payA, payB] = await Promise.all([
    client.pay(userA, holdA.body.holdId),
    client.pay(userB, holdB.body.holdId),
  ]);
  assert.equal(payA.status, 200);
  assert.equal(payB.status, 200);
  assert.notEqual(payA.body.bookingReference, payB.body.bookingReference);
  assert.notEqual(payA.body.ticketCodes[0], payB.body.ticketCodes[0]);

  const seatsA = (await client.getSeats(undefined, SHOW_A)).body.seats;
  const seatsB = (await client.getSeats(undefined, SHOW_B)).body.seats;
  assert.equal(seatsA.find((s) => s.id === 'A1').status, 'SOLD');
  assert.equal(seatsB.find((s) => s.id === 'A1').status, 'SOLD');
  assert.equal(seatsA.find((s) => s.id === 'A2').status, 'AVAILABLE');
  assert.equal(seatsB.find((s) => s.id === 'A2').status, 'AVAILABLE');

  return 'A1 booked independently in two shows, unique refs and ticket codes';
}

async function testOneHoldPerAccountPerShow(client) {
  const user = client.users[12];
  const [hold1, hold2] = await Promise.all([
    client.holdInShow(user, SHOW_A, ['C1']),
    client.holdInShow(user, SHOW_B, ['C1']),
  ]);
  assert.equal(hold1.status, 201);
  assert.equal(hold2.status, 201);

  const dupInA = await client.holdInShow(user, SHOW_A, ['C2']);
  assert.equal(dupInA.status, 409);
  assert.equal(dupInA.body.error.code, 'ACTIVE_HOLD_EXISTS');

  assert.equal((await client.cancel(user, hold1.body.holdId)).status, 200);
  assert.equal((await client.cancel(user, hold2.body.holdId)).status, 200);
  return 'same customer can hold across shows, capped at 1 live hold per show';
}

async function testCrossShowAndAccountAuth(client) {
  const owner = client.users[13];
  const other = client.users[14];

  const hold = await client.holdInShow(owner, SHOW_A, ['D1']);
  assert.equal(hold.status, 201);
  assert.equal((await client.pay(other, hold.body.holdId)).status, 403);
  assert.equal((await client.cancel(other, hold.body.holdId)).status, 403);
  assert.equal((await client.api('POST', `/api/shows/${SHOW_B}/holds`, {
    user: owner, key: crypto.randomUUID(), body: { showId: SHOW_A, seatIds: ['D2'] },
  })).status, 400);
  assert.equal((await client.getSeats(owner, 'nonexistent_show')).status, 404);
  assert.equal((await client.pay(owner, hold.body.holdId)).status, 200);
  assert.equal((await client.api('GET', `/api/bookings/mine/${hold.body.holdId}`, { user: other })).status, 403);
  assert.equal((await client.api('GET', `/api/bookings/mine/${hold.body.holdId}`, { user: owner })).status, 200);
  return 'cross-show mismatch, non-owner payment, release and booking read rejected';
}

async function testAdminCrudAndSafety(client, pool) {
  const customer = client.users[15];
  for (const [method, route, body] of [
    ['GET', '/api/admin/overview'],
    ['GET', '/api/admin/concerts'],
    ['POST', '/api/admin/concerts', { title: 'x', artist: 'y', genre: 'Rock', description: 'z' }],
    ['GET', '/api/admin/venues'],
    ['POST', '/api/admin/venues', { name: 'v', city: 'c', address: 'a' }],
    ['GET', '/api/admin/shows'],
    ['GET', '/api/admin/bookings'],
  ]) {
    assert.equal((await client.api(method, route, { user: customer, body })).status, 403);
  }

  const venueRes = await client.api('POST', '/api/admin/venues', {
    user: client.admin,
    body: { name: 'Test Pavilion', city: 'Pune', address: '12 MG Road, Pune' },
  });
  assert.equal(venueRes.status, 201);
  const venueId = venueRes.body.venue.id;

  const concertRes = await client.api('POST', '/api/admin/concerts', {
    user: client.admin,
    body: {
      title: 'Pune Synth Night',
      artist: 'Circuit Drift',
      genre: 'Electronic',
      description: 'Live modular synth showcase.',
      posterUrl: '/posters/aurora-pulse.svg',
      featured: false,
    },
  });
  assert.equal(concertRes.status, 201);
  const eventId = concertRes.body.concert.id;
  assert.equal(concertRes.body.concert.status, 'DRAFT');

  // Draft concert must be hidden from public discovery.
  const pubBefore = await client.api('GET', `/api/concerts/${concertRes.body.concert.slug}`);
  assert.equal(pubBefore.status, 404);

  // Publishing with 0 shows is rejected.
  const emptyPublish = await client.api('PATCH', `/api/admin/concerts/${eventId}`, {
    user: client.admin,
    body: { status: 'PUBLISHED' },
  });
  assert.equal(emptyPublish.status, 409);

  const startsAt = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
  const opensAt = new Date(Date.now() - 3600 * 1000).toISOString();

  // Invalid tier gap must fail validation.
  const badShow = await client.api('POST', '/api/admin/shows', {
    user: client.admin,
    body: {
      eventId,
      venueId,
      label: 'Bad Show',
      startsAt,
      bookingOpensAt: opensAt,
      bookingClosesAt: startsAt,
      seatRows: 4,
      seatsPerRow: 6,
      tiers: [{ key: 'vip', name: 'VIP', pricePaise: 300000, rowStart: 'A', rowEnd: 'B' }],
    },
  });
  assert.equal(badShow.status, 400);

  const showRes = await client.api('POST', '/api/admin/shows', {
    user: client.admin,
    body: {
      eventId,
      venueId,
      label: 'Main Set',
      startsAt,
      bookingOpensAt: opensAt,
      bookingClosesAt: startsAt,
      status: 'ON_SALE',
      seatRows: 4,
      seatsPerRow: 6,
      tiers: [
        { key: 'vip', name: 'VIP', pricePaise: 300000, rowStart: 'A', rowEnd: 'B' },
        { key: 'reg', name: 'Regular', pricePaise: 150000, rowStart: 'C', rowEnd: 'D' },
      ],
    },
  });
  assert.equal(showRes.status, 201);
  assert.equal(showRes.body.show.seatsCreated, 24);
  const showId = showRes.body.show.id;
  const vipTierId = showRes.body.show.pricingTiers[0].id;
  const regTierId = showRes.body.show.pricingTiers[1].id;

  const publishRes = await client.api('PATCH', `/api/admin/concerts/${eventId}`, {
    user: client.admin,
    body: { status: 'PUBLISHED' },
  });
  assert.equal(publishRes.status, 200);

  // Customer holds A1 -> unsafe price change, unsafe cancel, and unsafe seat block must all return 409!
  const hold = await client.holdInShow(customer, showId, ['A1']);
  assert.equal(hold.status, 201);

  assert.equal((await client.api('PATCH', `/api/admin/shows/${showId}/tiers/${vipTierId}`, {
    user: client.admin,
    body: { pricePaise: 400000 },
  })).status, 409);

  assert.equal((await client.api('PATCH', `/api/admin/shows/${showId}`, {
    user: client.admin,
    body: { status: 'CANCELLED' },
  })).status, 409);

  assert.equal((await client.api('POST', `/api/admin/shows/${showId}/seats/update`, {
    user: client.admin,
    body: { action: 'BLOCK', seatIds: ['A1', 'A2'] },
  })).status, 409);
  // Ensure A2 was NOT partially blocked.
  assert.equal((await client.getSeats(null, showId)).body.seats.find((s) => s.id === 'A2').status, 'AVAILABLE');

  // Pay A1, then verify safe changes work on AVAILABLE seats while SOLD seat keeps original price.
  const paid = await client.pay(customer, hold.body.holdId);
  assert.equal(paid.status, 200);

  assert.equal((await client.api('POST', `/api/admin/shows/${showId}/seats/update`, {
    user: client.admin,
    body: { action: 'BLOCK', seatIds: ['A2'] },
  })).status, 200);
  assert.equal((await client.holdInShow(client.users[16], showId, ['A2'])).status, 409);

  const priceUpdate = await client.api('PATCH', `/api/admin/shows/${showId}/tiers/${vipTierId}`, {
    user: client.admin,
    body: { pricePaise: 360000 },
  });
  assert.equal(priceUpdate.status, 200);
  const { rows: [soldRow] } = await pool.query(
    'SELECT price FROM bookings WHERE show_id = $1 AND seat_id = $2',
    [showId, 'A1']
  );
  assert.equal(soldRow.price, 300000);

  assert.equal((await client.api('POST', `/api/admin/shows/${showId}/seats/update`, {
    user: client.admin,
    body: { action: 'SET_TIER', seatIds: ['A3'], tierId: regTierId },
  })).status, 200);

  // Cancel concert safely; historical booking must remain intact and no secrets leaked in admin bookings.
  assert.equal((await client.api('PATCH', `/api/admin/concerts/${eventId}`, {
    user: client.admin,
    body: { status: 'CANCELLED' },
  })).status, 200);
  assert.equal((await client.holdInShow(client.users[16], showId, ['B1'])).status, 409);

  const adminBookings = await client.api(
    'GET',
    `/api/admin/bookings?showId=${showId}&q=${encodeURIComponent(paid.body.bookingReference)}&page=1&pageSize=10`,
    { user: client.admin }
  );
  assert.equal(adminBookings.status, 200);
  assert.equal(adminBookings.body.total, 1);
  const rawJson = JSON.stringify(adminBookings.body);
  assert.ok(!rawJson.includes('password_hash') && !rawJson.includes('token_hash'));

  // Archive concert safely so subsequent stats/catalog checks stay tidy.
  assert.equal((await client.api('PATCH', `/api/admin/concerts/${eventId}`, {
    user: client.admin,
    body: { status: 'ARCHIVED' },
  })).status, 200);
  const { rows: [preserved] } = await pool.query('SELECT COUNT(*)::int AS cnt FROM bookings WHERE show_id = $1', [showId]);
  assert.equal(preserved.cnt, 1);

  return 'RBAC, CRUD, unsafe hold/sold guards, price preservation & booking search';
}

async function testShowSseAndCacheIsolation(client) {
  const show1Seats1 = await client.getSeats(null, SHOW_A);
  const show2Seats1 = await client.getSeats(null, SHOW_B);
  const etag1 = show1Seats1.headers.get('etag');
  const etag2 = show2Seats1.headers.get('etag');

  const ac = new AbortController();
  const [s1, s2] = await Promise.all([
    fetch(`${client.baseUrl}/api/shows/${SHOW_A}/events`, { signal: ac.signal }),
    fetch(`${client.baseUrl}/api/shows/${SHOW_B}/events`, { signal: ac.signal }),
  ]);
  const r1 = s1.body.pipeThrough(new TextDecoderStream()).getReader();
  const r2 = s2.body.pipeThrough(new TextDecoderStream()).getReader();

  async function readFrame(reader, timeoutMs = 4000) {
    return Promise.race([
      reader.read(),
      new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), timeoutMs)),
    ]);
  }

  try {
    // Drain initial ': connected' comment on both streams.
    await r1.read();
    await r2.read();

    const hold = await client.holdInShow(client.users[18], SHOW_A, ['B3']);
    assert.equal(hold.status, 201);

    const frame1 = await readFrame(r1, 3000);
    assert.ok(!frame1.timeout && frame1.value.includes(SHOW_A), 'show A must receive seats-changed');

    const frame2 = await readFrame(r2, 400);
    assert.equal(frame2.timeout, true, 'show B must NOT receive show A SSE events');

    const checkA = await fetch(`${client.baseUrl}/api/shows/${SHOW_A}/seats`, {
      headers: { 'If-None-Match': etag1 },
    });
    const checkB = await fetch(`${client.baseUrl}/api/shows/${SHOW_B}/seats`, {
      headers: { 'If-None-Match': etag2 },
    });
    assert.equal(checkA.status, 200);
    assert.equal(checkB.status, 304);

    assert.equal((await client.cancel(client.users[18], hold.body.holdId)).status, 200);
  } finally {
    ac.abort();
    await r1.cancel().catch(() => {});
    await r2.cancel().catch(() => {});
  }
  return 'SSE and ETag caches isolated strictly per show';
}

async function testDiscoveryAndFilters(client) {
  const all = await client.api('GET', '/api/concerts');
  assert.equal(all.status, 200);
  assert.ok(all.body.concerts.length >= 6);
  assert.ok(all.body.filters.cities.includes('Mumbai'));
  assert.ok(all.body.filters.genres.includes('Jazz'));

  const mumbai = await client.api('GET', '/api/concerts?city=Mumbai');
  assert.ok(mumbai.body.concerts.length >= 1);
  assert.ok(mumbai.body.concerts.every((c) => c.cities.includes('Mumbai')));

  const jazz = await client.api('GET', '/api/concerts?genre=Jazz');
  assert.ok(jazz.body.concerts.every((c) => c.genre === 'Jazz'));

  const search = await client.api('GET', '/api/concerts?q=Ananya');
  assert.equal(search.body.concerts.length, 1);
  assert.equal(search.body.concerts[0].slug, 'monsoon-ragas');

  assert.equal((await client.api('GET', '/api/concerts?date=not-a-date')).status, 400);
  // Invalid calendar dates must return 400 (never PostgreSQL 500).
  for (const badDate of ['2027-02-30', '2027-02-29', '1900-02-29', '2027-13-01', '2027-00-10', '2027-04-31', '2027-01-00']) {
    const res = await client.api('GET', `/api/concerts?date=${badDate}`);
    assert.equal(res.status, 400, `expected 400 for invalid date ${badDate}`);
    assert.equal(res.body?.error?.code, 'VALIDATION_ERROR');
  }
  // Valid calendar dates including leap years must succeed with 200.
  for (const goodDate of ['2024-02-29', '2028-02-29', '2000-02-29', '2027-12-31']) {
    const res = await client.api('GET', `/api/concerts?date=${goodDate}`);
    assert.equal(res.status, 200, `expected 200 for valid date ${goodDate}`);
  }

  const scopedStats = await client.getStats(SHOW_A);
  assert.equal(scopedStats.status, 200);
  assert.equal(scopedStats.body.ok, true);
  assert.equal(scopedStats.body.seats.total, 160);
  return 'search, city/genre/date filters, scoped stats verified';
}

async function testStalePricingRegression(client, pool) {
  const venueRes = await client.api('POST', '/api/admin/venues', {
    user: client.admin,
    body: { name: 'Pricing Regression Hall', city: 'Ahmedabad', address: '10 Riverfront Road' },
  });
  assert.equal(venueRes.status, 201);
  const concertRes = await client.api('POST', '/api/admin/concerts', {
    user: client.admin,
    body: {
      title: 'Pricing Check Live',
      artist: 'Tempo Lab',
      genre: 'Electronic',
      description: 'Regression show for tier price propagation across expired holds.',
      posterUrl: '/posters/aurora-pulse.svg',
      featured: false,
    },
  });
  assert.equal(concertRes.status, 201);
  const eventId = concertRes.body.concert.id;
  const startsAt = new Date(Date.now() + 20 * 24 * 3600 * 1000).toISOString();
  const opensAt = new Date(Date.now() - 3600 * 1000).toISOString();
  const showRes = await client.api('POST', '/api/admin/shows', {
    user: client.admin,
    body: {
      eventId,
      venueId: venueRes.body.venue.id,
      label: 'Pricing Test Show',
      startsAt,
      bookingOpensAt: opensAt,
      bookingClosesAt: startsAt,
      status: 'ON_SALE',
      seatRows: 2,
      seatsPerRow: 4,
      tiers: [{ key: 'premium', name: 'Premium', pricePaise: 500000, rowStart: 'A', rowEnd: 'B' }],
    },
  });
  assert.equal(showRes.status, 201);
  const showId = showRes.body.show.id;
  const tierId = showRes.body.show.pricingTiers[0].id;
  assert.equal((await client.api('PATCH', `/api/admin/concerts/${eventId}`, {
    user: client.admin,
    body: { status: 'PUBLISHED' },
  })).status, 200);

  const u1 = client.users[19];
  const u2 = client.users[20];
  const u3 = client.users[21];

  // Confirm one seat as SOLD at the original price (500000) to verify history is preserved.
  const soldHold = await client.holdInShow(u3, showId, ['B4']);
  assert.equal(soldHold.status, 201);
  assert.equal((await client.pay(u3, soldHold.body.holdId)).status, 200);

  // Hold A1 at 500000; while active, changing tier price to 600000 must fail with 409.
  const hold1 = await client.holdInShow(u1, showId, ['A1']);
  assert.equal(hold1.status, 201);
  assert.equal(hold1.body.totalPaise, 500000);
  const blockedChange = await client.api('PATCH', `/api/admin/shows/${showId}/tiers/${tierId}`, {
    user: client.admin,
    body: { pricePaise: 600000 },
  });
  assert.equal(blockedChange.status, 409);

  // Force the hold expired while blocking the sweeper so A1 remains HELD in the DB.
  const blocker = await pool.connect();
  let hold2;
  try {
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM holds WHERE id = $1 FOR UPDATE', [hold1.body.holdId]);
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, hold1.body.expiresAt - hold1.body.serverTime + 150)));

    // Price update must succeed once expired AND update expired-but-unswept seat A1 immediately.
    const priceRes = await client.api('PATCH', `/api/admin/shows/${showId}/tiers/${tierId}`, {
      user: client.admin,
      body: { pricePaise: 600000 },
    });
    assert.equal(priceRes.status, 200);
    assert.equal(priceRes.body.updatedSeats, 7); // 8 seats minus 1 SOLD seat (B4)

    const { rows: [seatA1] } = await pool.query(
      'SELECT status, price FROM seats WHERE show_id = $1 AND id = $2',
      [showId, 'A1']
    );
    assert.equal(seatA1.status, 'HELD');
    assert.equal(seatA1.price, 600000);

    // Seat view must expose 600000 for A1 even before cleanup.
    const seatList = await client.getSeats(null, showId);
    assert.equal(seatList.body.seats.find((s) => s.id === 'A1').pricePaise, 600000);

    // Another customer holding A1 before the sweeper runs must be charged 600000 (not 500000).
    hold2 = await client.holdInShow(u2, showId, ['A1']);
    assert.equal(hold2.status, 201);
    assert.equal(hold2.body.totalPaise, 600000);
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
  }

  // Late payment on hold1 must still return 410 and must not disturb hold2 or its 600000 price.
  assert.equal((await client.pay(u1, hold1.body.holdId)).status, 410);
  // Manual release of hold2 must return A1 as AVAILABLE at 600000.
  assert.equal((await client.cancel(u2, hold2.body.holdId)).status, 200);
  const { rows: [releasedA1] } = await pool.query(
    'SELECT status, price FROM seats WHERE show_id = $1 AND id = $2',
    [showId, 'A1']
  );
  assert.equal(releasedA1.status, 'AVAILABLE');
  assert.equal(releasedA1.price, 600000);

  // Verify sweeper reclamation also resyncs seats to the current tier price.
  const hold3 = await client.holdInShow(u2, showId, ['A2']);
  assert.equal(hold3.status, 201);
  assert.equal(hold3.body.totalPaise, 600000);
  await pool.query(
    'UPDATE seats SET price = 450000 WHERE show_id = $1 AND id = $2',
    [showId, 'A2']
  );
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, hold3.body.expiresAt - hold3.body.serverTime + 150)));
  const { sweepOnce } = require('../server/services/sweeper');
  await sweepOnce();
  const { rows: [sweptA2] } = await pool.query(
    'SELECT status, price FROM seats WHERE show_id = $1 AND id = $2',
    [showId, 'A2']
  );
  assert.equal(sweptA2.status, 'AVAILABLE');
  assert.equal(sweptA2.price, 600000);

  // Paid booking on B4 must keep its original historical price (500000).
  const { rows: [soldBooking] } = await pool.query(
    'SELECT price FROM bookings WHERE show_id = $1 AND seat_id = $2',
    [showId, 'B4']
  );
  assert.equal(soldBooking.price, 500000);

  // Archive test concert cleanly.
  assert.equal((await client.api('PATCH', `/api/admin/concerts/${eventId}`, {
    user: client.admin,
    body: { status: 'ARCHIVED' },
  })).status, 200);

  return 'expired hold, manual release and sweeper all use 600000; paid booking kept at 500000';
}

const phase3Tests = [
  ['Matching seat IDs booked across shows', testMatchingSeatsAcrossShows],
  ['One active hold per account per show', testOneHoldPerAccountPerShow],
  ['Cross-show & cross-account authorization', testCrossShowAndAccountAuth],
  ['Admin CRUD, RBAC & unsafe change guards', testAdminCrudAndSafety],
  ['Show-specific SSE & cache isolation', testShowSseAndCacheIsolation],
  ['Discovery search, filters & show stats', testDiscoveryAndFilters],
  ['Stale pricing across expired holds', testStalePricingRegression],
];

module.exports = { phase3Tests };
