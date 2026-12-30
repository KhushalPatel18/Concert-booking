const crypto = require('crypto');
const config = require('../config');
const { pool } = require('../db');
const { AppError } = require('../errors');
const { getVersion } = require('./events');

const listSeatsSQL = `
  SELECT
    floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint AS server_time,
    s.id,
    s.row_label,
    s.number,
    s.price,
    s.status AS seat_status,
    s.hold_id,
    h.user_id AS hold_user_id,
    h.status AS hold_status,
    h.expires_at AS hold_expires_at
  FROM seats s
  LEFT JOIN holds h ON h.id = s.hold_id
  ORDER BY s.row_label ASC, s.number ASC
`;

// Shared seat-map cache keyed by (version, nextExpiryAt).
// Invariant: cache is never trusted past the earliest active hold's expires_at,
// so expired holds immediately appear AVAILABLE without waiting for the sweeper.
let sharedCache = null;
let loading = null;

async function buildSharedCache(version) {
  const startedAt = performance.now();
  const { rows } = await pool.query(listSeatsSQL);
  const now = rows[0]?.server_time ?? Date.now();
  let nextExpiryAt = Infinity;
  const baseSeats = rows.map((row) => {
    let status = 'AVAILABLE';
    if (row.seat_status === 'SOLD') {
      status = 'SOLD';
    } else if (
      row.seat_status === 'HELD' &&
      row.hold_status === 'ACTIVE' &&
      row.hold_expires_at > now
    ) {
      status = 'HELD';
      if (row.hold_expires_at < nextExpiryAt) {
        nextExpiryAt = row.hold_expires_at;
      }
    }

    return {
      id: row.id,
      row: row.row_label,
      number: row.number,
      pricePaise: row.price,
      status,
      holdId: status === 'HELD' ? row.hold_id : null,
      holdUserId: status === 'HELD' ? row.hold_user_id : null,
      expiresAt: status === 'HELD' ? row.hold_expires_at : null,
    };
  });

  return {
    version,
    // Start the expiry budget before the query so latency can only shorten it.
    validUntil: startedAt + (nextExpiryAt - now),
    serverTime: now,
    loadedAt: performance.now(),
    baseSeats,
    owners: new Set(baseSeats.filter((s) => s.holdUserId).map((s) => s.holdUserId)),
    userProjections: new Map(),
  };
}

async function getSharedCache() {
  while (
    !sharedCache ||
    sharedCache.version !== getVersion() ||
    performance.now() >= sharedCache.validUntil
  ) {
    const version = getVersion();
    if (loading?.version !== version) {
      const promise = buildSharedCache(version).finally(() => {
        if (loading?.version === version) loading = null;
      });
      loading = { version, promise };
    }
    const snapshot = await loading.promise;
    // A commit during the asynchronous SELECT must not repopulate a stale map.
    // Recheck the deadline too, in case this query spanned expiry.
    if (version === getVersion()) sharedCache = snapshot;
  }
  return sharedCache;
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
      status: s.status,
      mine,
    };
    if (mine) {
      seat.holdId = s.holdId;
      seat.expiresAt = s.expiresAt;
    }
    return seat;
  });

  const digest = crypto
    .createHash('sha256')
    .update(JSON.stringify(seats))
    .digest('hex')
    .slice(0, 24);
  const etag = `"${digest}"`;

  const projection = { seats, etag };
  // Cache the public projection and only a bounded number of owner views.
  if (cacheKey === null || cache.userProjections.size < 16) {
    cache.userProjections.set(cacheKey, projection);
  }
  return projection;
}

async function listSeatsWithETag(userId = null) {
  const cache = await getSharedCache();
  const now = cache.serverTime + Math.floor(performance.now() - cache.loadedAt);
  const { seats, etag } = getUserProjection(cache, userId);
  return {
    serverTime: now,
    seats,
    etag,
  };
}

/**
 * Finds the best group of N adjacent AVAILABLE seats in a single row,
 * preferring rows closest to the middle row and blocks closest to row centre.
 */
async function suggestSeats(rawCount) {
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

  const { seats } = await listSeatsWithETag();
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
  const centerSeat = (config.SEATS_PER_ROW + 1) / 2;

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
      if (!ok) {
        continue;
      }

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
    seatIds: best.seatIds,
    row: best.row,
    totalPaise: best.totalPaise,
  };
}

module.exports = {
  listSeatsWithETag,
  suggestSeats,
};
