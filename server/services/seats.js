const crypto = require('crypto');
const config = require('../config');
const { pool } = require('../db');
const { DEFAULT_SHOW_ID } = require('../constants');
const { AppError } = require('../errors');
const { getVersion } = require('./events');
const { computeShowBookability } = require('./concerts');

const showMetaSQL = `
  SELECT
    floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint AS server_time,
    sh.id, sh.event_id, sh.label, sh.starts_at, sh.booking_opens_at, sh.booking_closes_at,
    sh.status AS show_status, sh.seat_rows, sh.seats_per_row,
    e.status AS event_status, e.title AS event_title, e.artist AS event_artist
  FROM shows sh
  JOIN events e ON e.id = sh.event_id
  WHERE sh.id = $1
    AND e.status IN ('PUBLISHED', 'CANCELLED')
    AND sh.status <> 'ARCHIVED'
`;

const listSeatsSQL = `
  SELECT
    s.id,
    s.row_label,
    s.number,
    s.price,
    pt.price_paise AS tier_price_paise,
    s.tier_id,
    pt.tier_key,
    pt.name AS tier_name,
    s.status AS seat_status,
    s.hold_id,
    h.user_id AS hold_user_id,
    h.status AS hold_status,
    h.expires_at AS hold_expires_at,
    h.expires_at > floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint AS unexpired
  FROM seats s
  JOIN pricing_tiers pt ON pt.id = s.tier_id AND pt.show_id = s.show_id
  LEFT JOIN holds h ON h.id = s.hold_id
  WHERE s.show_id = $1
  ORDER BY s.row_label ASC, s.number ASC
`;

const listTiersSQL = `
  SELECT id, tier_key AS "key", name, price_paise AS "pricePaise",
         row_start AS "rowStart", row_end AS "rowEnd", sort_order AS "sortOrder"
  FROM pricing_tiers
  WHERE show_id = $1
  ORDER BY sort_order ASC, row_start ASC
`;

// A single PostgreSQL snapshot supplies inventory, pricing and time. On
// Fluid compute an unchanged poll sends only metadata back from Neon.
// Hash time-dependent flags, never the ticking clock. Include the viewer
// because "mine" and the presence of private hold details depend on it.
const snapshotSQL = `
  WITH meta AS (${showMetaSQL}),
  snapshot AS MATERIALIZED (
    SELECT meta AS info,
      COALESCE((SELECT json_agg(seat) FROM (${listSeatsSQL}) seat), '[]') AS inventory,
      COALESCE((SELECT json_agg(tier) FROM (${listTiersSQL}) tier), '[]') AS tiers
    FROM meta
  ),
  tagged AS MATERIALIZED (
    SELECT *, CASE WHEN $2::boolean THEN
      '"' || encode(sha256(convert_to(json_build_array(
        $3::text, to_jsonb(info) - 'server_time',
        (info).server_time >= floor(extract(epoch FROM (info).booking_opens_at) * 1000),
        (info).server_time > floor(extract(epoch FROM (info).booking_closes_at) * 1000),
        tiers, inventory
      )::text, 'UTF8')), 'hex') || '"'
    END AS etag
    FROM snapshot
  )
  SELECT (info).*, etag, tiers,
         CASE WHEN etag = $4 THEN NULL ELSE inventory END AS inventory
  FROM tagged
`;

// Persistent server only. Per-show seat-map cache keyed by (showId, version, nextTransitionAt).
// Invariant: mutating show A invalidates ONLY show A's cache entry; show B keeps serving warm ETag hits.
const sharedCaches = new Map();
const loadingByShow = new Map();

function normalizeShowId(showId) {
  const id = showId || DEFAULT_SHOW_ID;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) {
    throw new AppError(404, 'NOT_FOUND', 'Show not found');
  }
  return id;
}

async function buildSharedCache(showId, version, userId = null, ifNoneMatch = null) {
  const startedAt = performance.now();
  const { rows: [showMeta] } = await pool.query(snapshotSQL, [showId, config.SERVERLESS, userId, ifNoneMatch]);
  if (!showMeta) {
    throw new AppError(404, 'NOT_FOUND', 'Show not found');
  }

  if (!showMeta.inventory) return { unchanged: true, etag: showMeta.etag };
  const { inventory: rows, tiers: pricingTiers } = showMeta;

  const now = showMeta.server_time;
  let nextTransitionAt = Infinity;
  const opensMs = new Date(showMeta.booking_opens_at).getTime();
  const closesMs = new Date(showMeta.booking_closes_at).getTime();
  if (opensMs > now && opensMs < nextTransitionAt) nextTransitionAt = opensMs;
  if (closesMs > now && closesMs < nextTransitionAt) nextTransitionAt = closesMs;

  let availableCount = 0;
  const baseSeats = rows.map((row) => {
    let status = 'AVAILABLE';
    if (row.seat_status === 'SOLD') {
      status = 'SOLD';
    } else if (row.seat_status === 'BLOCKED') {
      status = 'BLOCKED';
    } else if (
      row.seat_status === 'HELD' &&
      row.hold_status === 'ACTIVE' &&
      row.unexpired
    ) {
      status = 'HELD';
      if (row.hold_expires_at < nextTransitionAt) {
        nextTransitionAt = row.hold_expires_at;
      }
    } else {
      availableCount += 1;
    }

    return {
      id: row.id,
      row: row.row_label,
      number: row.number,
      // Always expose the current tier price for bookable seats (including expired unswept holds).
      pricePaise: status === 'AVAILABLE' ? row.tier_price_paise : row.price,
      tierId: row.tier_id,
      tierKey: row.tier_key,
      tierName: row.tier_name,
      status,
      holdId: status === 'HELD' ? row.hold_id : null,
      holdUserId: status === 'HELD' ? row.hold_user_id : null,
      expiresAt: status === 'HELD' ? row.hold_expires_at : null,
    };
  });

  const bookability = computeShowBookability(showMeta, now, availableCount);

  return {
    showId,
    version,
    etag: showMeta.etag,
    // Start expiry budget before query returned so DB/network latency can only shorten reuse.
    validUntil: Number.isFinite(nextTransitionAt) ? startedAt + (nextTransitionAt - now) : Infinity,
    serverTime: now,
    loadedAt: performance.now(),
    show: {
      id: showMeta.id,
      eventId: showMeta.event_id,
      label: showMeta.label,
      eventTitle: showMeta.event_title,
      eventArtist: showMeta.event_artist,
      eventStatus: showMeta.event_status,
      status: showMeta.show_status,
      startsAt: new Date(showMeta.starts_at).toISOString(),
      bookingOpensAt: new Date(showMeta.booking_opens_at).toISOString(),
      bookingClosesAt: new Date(showMeta.booking_closes_at).toISOString(),
      seatRows: showMeta.seat_rows,
      seatsPerRow: showMeta.seats_per_row,
      bookable: bookability.bookable,
      bookingReason: bookability.bookingReason,
      pricingTiers,
    },
    baseSeats,
    owners: new Set(baseSeats.filter((s) => s.holdUserId).map((s) => s.holdUserId)),
    userProjections: new Map(),
  };
}

async function getSharedCache(showId) {
  let cache = sharedCaches.get(showId);
  while (
    !cache ||
    cache.version !== getVersion(showId) ||
    performance.now() >= cache.validUntil
  ) {
    const version = getVersion(showId);
    let inflight = loadingByShow.get(showId);
    if (inflight?.version !== version) {
      const promise = buildSharedCache(showId, version).finally(() => {
        if (loadingByShow.get(showId)?.version === version) {
          loadingByShow.delete(showId);
        }
      });
      inflight = { version, promise };
      loadingByShow.set(showId, inflight);
    }
    const snapshot = await inflight.promise;
    if (version === getVersion(showId)) {
      sharedCaches.set(showId, snapshot);
      cache = snapshot;
    } else {
      cache = sharedCaches.get(showId);
    }
  }
  return cache;
}

function getUserProjection(cache, userId) {
  const cacheKey = cache.owners.has(userId) ? userId : null;
  const existing = cache.userProjections.get(cacheKey);
  if (existing) {
    return existing;
  }

  const seats = cache.baseSeats.map((s) => {
    const mine = Boolean(s.status === 'HELD' && userId && s.holdUserId === userId);
    const seat = {
      id: s.id,
      row: s.row,
      number: s.number,
      pricePaise: s.pricePaise,
      tierId: s.tierId,
      tierKey: s.tierKey,
      tierName: s.tierName,
      status: s.status,
      mine,
    };
    if (mine) {
      seat.holdId = s.holdId;
      seat.expiresAt = s.expiresAt;
    }
    return seat;
  });

  if (cache.etag) return { seats, etag: cache.etag };
  const digest = crypto
    .createHash('sha256')
    .update(JSON.stringify({
      show: cache.show,
      seats,
    }))
    .digest('hex')
    .slice(0, 24);
  const etag = `"${digest}"`;

  const projection = { seats, etag };
  if (cacheKey === null || cache.userProjections.size < 16) {
    cache.userProjections.set(cacheKey, projection);
  }
  return projection;
}

async function listSeatsWithETag(userId = null, showId = DEFAULT_SHOW_ID, ifNoneMatch = null) {
  const id = normalizeShowId(showId);
  const cache = config.SERVERLESS
    ? await buildSharedCache(id, null, userId, ifNoneMatch)
    : await getSharedCache(id);
  if (cache.unchanged) return cache;
  const now = cache.serverTime + Math.floor(performance.now() - cache.loadedAt);
  const { seats, etag } = getUserProjection(cache, userId);
  return {
    serverTime: now,
    showId: id,
    show: cache.show,
    seats,
    etag,
  };
}

/**
 * Finds the best group of N adjacent AVAILABLE seats in a single row for a show,
 * preferring rows closest to the middle row and blocks closest to row centre.
 */
async function suggestSeats(rawCount, showId = DEFAULT_SHOW_ID) {
  const parsed = Number(rawCount);
  if (
    rawCount === undefined ||
    rawCount === '' ||
    !Number.isInteger(parsed) ||
    parsed < 1 ||
    parsed > config.MAX_SEATS_PER_HOLD
  ) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `count must be an integer between 1 and ${config.MAX_SEATS_PER_HOLD}`
    );
  }

  const { show, seats } = await listSeatsWithETag(null, showId);
  if (!show.bookable && show.bookingReason !== 'SOLD_OUT') {
    throw new AppError(409, 'SHOW_UNAVAILABLE', `This show is not currently open for booking (${show.bookingReason}).`);
  }

  const rowMap = new Map();
  for (const seat of seats) {
    let rowList = rowMap.get(seat.row);
    if (!rowList) {
      rowList = [];
      rowMap.set(seat.row, rowList);
    }
    rowList.push(seat);
  }

  const rows = Array.from(rowMap.values());
  const middleRow = (rows.length - 1) / 2;
  const centerSeat = (show.seatsPerRow + 1) / 2;

  let best = null;

  rows.forEach((rowSeats, rowIndex) => {
    const rowDistance = Math.abs(rowIndex - middleRow);
    for (let i = 0; i <= rowSeats.length - parsed; i += 1) {
      let ok = true;
      let totalPaise = 0;
      for (let offset = 0; offset < parsed; offset += 1) {
        const current = rowSeats[i + offset];
        if (current.status !== 'AVAILABLE') {
          ok = false;
          break;
        }
        if (offset > 0 && current.number !== rowSeats[i + offset - 1].number + 1) {
          ok = false;
          break;
        }
        totalPaise += current.pricePaise;
      }
      if (!ok) continue;

      const startNum = rowSeats[i].number;
      const endNum = rowSeats[i + parsed - 1].number;
      const blockCenter = (startNum + endNum) / 2;
      const seatDistance = Math.abs(blockCenter - centerSeat);

      const isBetter =
        !best ||
        rowDistance < best.rowDistance ||
        (rowDistance === best.rowDistance && seatDistance < best.seatDistance) ||
        (rowDistance === best.rowDistance &&
          seatDistance === best.seatDistance &&
          rowIndex < best.rowIndex) ||
        (rowDistance === best.rowDistance &&
          seatDistance === best.seatDistance &&
          rowIndex === best.rowIndex &&
          startNum < best.startNum);

      if (isBetter) {
        best = {
          rowDistance,
          seatDistance,
          rowIndex,
          startNum,
          row: rowSeats[i].row,
          seatIds: rowSeats.slice(i, i + parsed).map((s) => s.id),
          totalPaise,
        };
      }
    }
  });

  if (!best) {
    throw new AppError(
      404,
      'NOT_FOUND',
      `No ${parsed} adjacent available seat(s) found`
    );
  }

  return {
    showId: show.id,
    seatIds: best.seatIds,
    row: best.row,
    totalPaise: best.totalPaise,
  };
}

module.exports = {
  listSeatsWithETag,
  suggestSeats,
};
