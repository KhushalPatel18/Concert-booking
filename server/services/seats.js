const crypto = require('crypto');
const config = require('../config');
const db = require('../db');
const { AppError } = require('../errors');
const { getVersion } = require('./events');

const listSeatsStmt = db.prepare(`
  SELECT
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
`);

// Shared seat-map cache keyed by (version, nextExpiryAt).
// Invariant: cache is never trusted past the earliest active hold's expires_at,
// so expired holds immediately appear AVAILABLE without waiting for the sweeper.
let sharedCache = null;

function buildSharedCache(now) {
  const currentVersion = getVersion();
  const rows = listSeatsStmt.all();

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

  sharedCache = {
    version: currentVersion,
    nextExpiryAt,
    baseSeats,
    userProjections: new Map(),
  };

  return sharedCache;
}

function getSharedCache(now) {
  const currentVersion = getVersion();
  if (
    sharedCache !== null &&
    sharedCache.version === currentVersion &&
    now < sharedCache.nextExpiryAt
  ) {
    return sharedCache;
  }
  return buildSharedCache(now);
}

function getUserProjection(cache, userId) {
  const cacheKey = userId || '';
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
  cache.userProjections.set(cacheKey, projection);
  return projection;
}

function listSeatsWithETag(userId = null) {
  const now = Date.now();
  const cache = getSharedCache(now);
  const { seats, etag } = getUserProjection(cache, userId);
  return {
    serverTime: now,
    seats,
    etag,
  };
}

function listSeats(userId = null) {
  const { serverTime, seats } = listSeatsWithETag(userId);
  return { serverTime, seats };
}

/**
 * Finds the best group of N adjacent AVAILABLE seats in a single row,
 * preferring rows closest to the middle row and blocks closest to row centre.
 */
function suggestSeats(rawCount) {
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

  const { seats } = listSeats(null);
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
  listSeats,
  listSeatsWithETag,
  suggestSeats,
};
