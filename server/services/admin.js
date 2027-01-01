const crypto = require('node:crypto');
const { pool, transaction, nowMs } = require('../db');
const { DEFAULT_POSTER_URL, EVENT_STATUSES, SHOW_STATUSES } = require('../constants');
const { AppError } = require('../errors');
const { bumpVersion } = require('./events');
const { seedSeatsForShow } = require('../seed');

const ID_PATTERN = /^[A-Za-z0-9_-]{1,120}$/;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEAT_ID_PATTERN = /^[A-Z]+[1-9]\d*$/;
const TIER_KEY_PATTERN = /^[a-z0-9_-]{1,40}$/;
const HOLD_FILTER_STATUSES = new Set(['ALL', 'PAID', 'ACTIVE', 'RELEASED', 'EXPIRED']);

function assertText(value, field, min, max) {
  if (typeof value !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(trimmed)) {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be between ${min} and ${max} characters`);
  }
  return trimmed;
}

function assertPosterUrl(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return DEFAULT_POSTER_URL;
  }
  if (typeof value !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'posterUrl must be a string');
  }
  const trimmed = value.trim();
  if (
    trimmed.length > 500 ||
    /\s/.test(trimmed) ||
    !(trimmed.startsWith('/') && !trimmed.startsWith('//') || trimmed.startsWith('https://'))
  ) {
    throw new AppError(400, 'VALIDATION_ERROR', 'posterUrl must be a relative /path or https:// URL');
  }
  return trimmed;
}

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

function assertDateIso(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be a valid ISO timestamp`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} is not a valid date/time`);
  }
  return date.toISOString();
}

function assertPositiveInt(value, field, max = 100_000_000) {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be an integer between 1 and ${max}`);
  }
  return value;
}

function assertId(id, label = 'ID') {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw new AppError(404, 'NOT_FOUND', `${label} not found`);
  }
  return id;
}

function validateShowTiers(tiers, seatRows) {
  if (!Array.isArray(tiers) || tiers.length === 0 || tiers.length > 10) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Provide between 1 and 10 pricing tiers');
  }

  const maxCharCode = 64 + seatRows;
  const maxRow = String.fromCharCode(maxCharCode);
  const covered = new Map();
  const seenKeys = new Set();

  const normalized = tiers.map((raw, index) => {
    const name = assertText(raw?.name, `tiers[${index}].name`, 1, 60);
    const rawKey = raw?.key || raw?.tierKey || slugify(name).replace(/-/g, '_');
    const key = String(rawKey).trim().toLowerCase();
    if (!TIER_KEY_PATTERN.test(key)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Invalid tier key: ${rawKey}`);
    }
    if (seenKeys.has(key)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Duplicate tier key: ${key}`);
    }
    seenKeys.add(key);

    const pricePaise = assertPositiveInt(Number(raw?.pricePaise), `tiers[${index}].pricePaise`);
    const rowStart = String(raw?.rowStart || '').trim().toUpperCase();
    const rowEnd = String(raw?.rowEnd || '').trim().toUpperCase();
    if (!/^[A-Z]$/.test(rowStart) || !/^[A-Z]$/.test(rowEnd) || rowStart > rowEnd || rowEnd > maxRow) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Tier "${name}" rows must fall within A-${maxRow} with rowStart <= rowEnd`
      );
    }

    for (let code = rowStart.charCodeAt(0); code <= rowEnd.charCodeAt(0); code += 1) {
      const ch = String.fromCharCode(code);
      if (covered.has(ch)) {
        throw new AppError(400, 'VALIDATION_ERROR', `Row ${ch} is covered by multiple pricing tiers`);
      }
      covered.set(ch, key);
    }

    return {
      id: `tier_${crypto.randomUUID()}`,
      key,
      name,
      pricePaise,
      rowStart,
      rowEnd,
      sortOrder: index + 1,
    };
  });

  for (let code = 65; code <= maxCharCode; code += 1) {
    const ch = String.fromCharCode(code);
    if (!covered.has(ch)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Row ${ch} is not covered by any pricing tier`);
    }
  }

  return normalized;
}

async function getOverview() {
  const [{ rows: [concertCounts] }, { rows: [showCounts] }, { rows: [salesCounts] }, { rows: perShowRows }] =
    await Promise.all([
      pool.query(`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE status = 'PUBLISHED')::int AS published,
          COUNT(*) FILTER (WHERE status = 'DRAFT')::int AS draft,
          COUNT(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled,
          COUNT(*) FILTER (WHERE status = 'ARCHIVED')::int AS archived
        FROM events
      `),
      pool.query(`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE status IN ('SCHEDULED', 'ON_SALE', 'SOLD_OUT') AND starts_at > clock_timestamp())::int AS upcoming
        FROM shows
      `),
      pool.query(`
        SELECT
          COUNT(*)::int AS tickets_sold,
          COALESCE(SUM(price), 0)::bigint AS revenue_paise
        FROM bookings
      `),
      pool.query(`
        SELECT
          floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint AS server_time,
          sh.id, sh.label, sh.starts_at, sh.status,
          e.id AS event_id, e.title AS event_title, e.status AS event_status,
          v.name AS venue_name, v.city AS venue_city,
          COALESCE(inv.total, 0)::int AS total,
          COALESCE(inv.sold, 0)::int AS sold,
          COALESCE(inv.held, 0)::int AS held,
          COALESCE(inv.blocked, 0)::int AS blocked,
          COALESCE(rev.revenue_paise, 0)::bigint AS revenue_paise
        FROM shows sh
        JOIN events e ON e.id = sh.event_id
        JOIN venues v ON v.id = sh.venue_id
        LEFT JOIN LATERAL (
          SELECT
            COUNT(*) AS total,
            COUNT(*) FILTER (WHERE s.status = 'SOLD') AS sold,
            COUNT(*) FILTER (WHERE s.status = 'BLOCKED') AS blocked,
            COUNT(*) FILTER (
              WHERE s.status = 'HELD'
                AND h.status = 'ACTIVE'
                AND h.expires_at > floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint
            ) AS held
          FROM seats s
          LEFT JOIN holds h ON h.id = s.hold_id AND h.show_id = s.show_id
          WHERE s.show_id = sh.id
        ) inv ON true
        LEFT JOIN LATERAL (
          SELECT COALESCE(SUM(b.price), 0) AS revenue_paise
          FROM bookings b
          WHERE b.show_id = sh.id
        ) rev ON true
        ORDER BY sh.starts_at ASC
      `),
    ]);

  let totalSeats = 0;
  let soldSeats = 0;
  let heldSeats = 0;
  let blockedSeats = 0;

  const perShow = perShowRows.map((row) => {
    const available = Math.max(0, row.total - row.sold - row.held - row.blocked);
    const sellable = Math.max(0, row.total - row.blocked);
    const occupancyPercent = sellable > 0 ? Number(((row.sold / sellable) * 100).toFixed(1)) : 0;
    totalSeats += row.total;
    soldSeats += row.sold;
    heldSeats += row.held;
    blockedSeats += row.blocked;
    return {
      id: row.id,
      label: row.label,
      startsAt: new Date(row.starts_at).toISOString(),
      status: row.status,
      eventId: row.event_id,
      eventTitle: row.event_title,
      eventStatus: row.event_status,
      venueName: row.venue_name,
      venueCity: row.venue_city,
      total: row.total,
      available,
      held: row.held,
      sold: row.sold,
      blocked: row.blocked,
      revenuePaise: row.revenue_paise,
      occupancyPercent,
    };
  });

  const sellableTotal = Math.max(0, totalSeats - blockedSeats);
  return {
    totalConcerts: concertCounts.total,
    publishedConcerts: concertCounts.published,
    draftConcerts: concertCounts.draft,
    cancelledConcerts: concertCounts.cancelled,
    archivedConcerts: concertCounts.archived,
    totalShows: showCounts.total,
    upcomingShows: showCounts.upcoming,
    ticketsSold: salesCounts.tickets_sold,
    simulatedRevenuePaise: salesCounts.revenue_paise,
    totalSeats,
    availableSeats: Math.max(0, totalSeats - soldSeats - heldSeats - blockedSeats),
    heldSeats,
    blockedSeats,
    occupancyPercent: sellableTotal > 0 ? Number(((soldSeats / sellableTotal) * 100).toFixed(1)) : 0,
    perShow,
  };
}

async function listAdminConcerts() {
  const { rows } = await pool.query(`
    SELECT
      e.id, e.slug, e.title, e.artist, e.genre, e.description,
      e.poster_url AS "posterUrl", e.featured, e.status,
      e.created_at AS "createdAt", e.updated_at AS "updatedAt",
      COUNT(DISTINCT sh.id)::int AS "showCount",
      COALESCE(SUM(bk.cnt), 0)::int AS "ticketsSold",
      COALESCE(SUM(bk.rev), 0)::bigint AS "revenuePaise"
    FROM events e
    LEFT JOIN shows sh ON sh.event_id = e.id
    LEFT JOIN LATERAL (
      SELECT COUNT(*) AS cnt, COALESCE(SUM(b.price), 0) AS rev
      FROM bookings b
      WHERE b.show_id = sh.id
    ) bk ON true
    GROUP BY e.id
    ORDER BY e.created_at DESC, e.title ASC
  `);
  return rows.map((row) => ({
    ...row,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  }));
}

async function createConcert(body) {
  const title = assertText(body?.title, 'title', 1, 160);
  const artist = assertText(body?.artist, 'artist', 1, 160);
  const genre = assertText(body?.genre, 'genre', 1, 80);
  const description = assertText(body?.description, 'description', 1, 4000);
  const posterUrl = assertPosterUrl(body?.posterUrl);
  const featured = Boolean(body?.featured);
  const slug = body?.slug ? assertText(body.slug, 'slug', 1, 120).toLowerCase() : slugify(title);
  if (!SLUG_PATTERN.test(slug)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Slug must contain only lowercase letters, numbers, and single hyphens');
  }

  // New concerts start in DRAFT until an admin adds a show and publishes.
  const id = `evt_${crypto.randomUUID()}`;
  try {
    const { rows: [created] } = await pool.query(`
      INSERT INTO events (id, slug, title, artist, genre, description, poster_url, featured, status)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'DRAFT')
      RETURNING id, slug, title, artist, genre, description, poster_url AS "posterUrl",
                featured, status, created_at AS "createdAt", updated_at AS "updatedAt"
    `, [id, slug, title, artist, genre, description, posterUrl, featured]);
    return {
      ...created,
      createdAt: new Date(created.createdAt).toISOString(),
      updatedAt: new Date(created.updatedAt).toISOString(),
    };
  } catch (err) {
    if (err.code === '23505') {
      throw new AppError(409, 'SLUG_EXISTS', `A concert with slug "${slug}" already exists`);
    }
    throw err;
  }
}

async function updateConcert(eventId, body) {
  assertId(eventId, 'Concert');
  const affectedShowIds = [];

  const updated = await transaction(async (client) => {
    const { rows: [existing] } = await client.query('SELECT * FROM events WHERE id = $1 FOR UPDATE', [eventId]);
    if (!existing) {
      throw new AppError(404, 'NOT_FOUND', 'Concert not found');
    }

    const title = body?.title !== undefined ? assertText(body.title, 'title', 1, 160) : existing.title;
    const artist = body?.artist !== undefined ? assertText(body.artist, 'artist', 1, 160) : existing.artist;
    const genre = body?.genre !== undefined ? assertText(body.genre, 'genre', 1, 80) : existing.genre;
    const description = body?.description !== undefined
      ? assertText(body.description, 'description', 1, 4000)
      : existing.description;
    const posterUrl = body?.posterUrl !== undefined ? assertPosterUrl(body.posterUrl) : existing.poster_url;
    const featured = body?.featured !== undefined ? Boolean(body.featured) : existing.featured;
    const slug = body?.slug !== undefined ? assertText(body.slug, 'slug', 1, 120).toLowerCase() : existing.slug;
    if (!SLUG_PATTERN.test(slug)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid slug format');
    }

    const nextStatus = body?.status !== undefined ? String(body.status).toUpperCase() : existing.status;
    if (!EVENT_STATUSES.includes(nextStatus)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Invalid status: ${nextStatus}`);
    }

    const { rows: shows } = await client.query(
      'SELECT id, status FROM shows WHERE event_id = $1 ORDER BY id FOR UPDATE',
      [eventId]
    );
    const now = await nowMs(client);

    if (nextStatus === 'PUBLISHED' && existing.status !== 'PUBLISHED') {
      const nonArchived = shows.filter((s) => s.status !== 'ARCHIVED' && s.status !== 'CANCELLED');
      if (nonArchived.length === 0) {
        throw new AppError(409, 'NO_SHOWS', 'Add at least one active show before publishing this concert.');
      }
    }

    if (['DRAFT', 'CANCELLED', 'ARCHIVED'].includes(nextStatus) && nextStatus !== existing.status) {
      const showIds = shows.map((s) => s.id);
      if (showIds.length > 0) {
        const { rowCount: activeHolds } = await client.query(`
          SELECT 1 FROM holds
          WHERE show_id = ANY($1::text[]) AND status = 'ACTIVE' AND expires_at > $2
          LIMIT 1
        `, [showIds, now]);
        if (activeHolds > 0) {
          throw new AppError(
            409,
            'ACTIVE_HOLDS_EXIST',
            'Cannot unpublish, cancel, or archive a concert while customers have active holds.'
          );
        }
      }
    }

    let preservedBookings = 0;
    if (shows.length > 0) {
      const showIds = shows.map((s) => s.id);
      const { rows: [bRow] } = await client.query(
        'SELECT COUNT(*)::int AS cnt FROM bookings WHERE show_id = ANY($1::text[])',
        [showIds]
      );
      preservedBookings = bRow.cnt;

      if (nextStatus === 'CANCELLED' && existing.status !== 'CANCELLED') {
        await client.query(`
          UPDATE shows SET status = 'CANCELLED', updated_at = now()
          WHERE event_id = $1 AND status NOT IN ('CANCELLED', 'ARCHIVED')
        `, [eventId]);
      } else if (nextStatus === 'ARCHIVED' && existing.status !== 'ARCHIVED') {
        await client.query(`
          UPDATE shows SET status = 'ARCHIVED', updated_at = now()
          WHERE event_id = $1 AND status <> 'ARCHIVED'
        `, [eventId]);
      }
      affectedShowIds.push(...showIds);
    }

    try {
      const { rows: [row] } = await client.query(`
        UPDATE events
        SET slug = $2, title = $3, artist = $4, genre = $5, description = $6,
            poster_url = $7, featured = $8, status = $9, updated_at = now()
        WHERE id = $1
        RETURNING id, slug, title, artist, genre, description, poster_url AS "posterUrl",
                  featured, status, created_at AS "createdAt", updated_at AS "updatedAt"
      `, [eventId, slug, title, artist, genre, description, posterUrl, featured, nextStatus]);
      return {
        ...row,
        createdAt: new Date(row.createdAt).toISOString(),
        updatedAt: new Date(row.updatedAt).toISOString(),
        bookingsPreserved: preservedBookings,
      };
    } catch (err) {
      if (err.code === '23505') {
        throw new AppError(409, 'SLUG_EXISTS', `A concert with slug "${slug}" already exists`);
      }
      throw err;
    }
  });

  for (const showId of affectedShowIds) {
    bumpVersion(showId);
  }
  return updated;
}

async function listAdminVenues() {
  const { rows } = await pool.query(`
    SELECT v.id, v.name, v.city, v.address,
           v.created_at AS "createdAt", v.updated_at AS "updatedAt",
           COUNT(sh.id)::int AS "showCount"
    FROM venues v
    LEFT JOIN shows sh ON sh.venue_id = v.id
    GROUP BY v.id
    ORDER BY v.city ASC, v.name ASC
  `);
  return rows.map((row) => ({
    ...row,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  }));
}

async function createVenue(body) {
  const name = assertText(body?.name, 'name', 1, 150);
  const city = assertText(body?.city, 'city', 1, 100);
  const address = assertText(body?.address, 'address', 1, 300);
  const id = `venue_${crypto.randomUUID()}`;
  try {
    const { rows: [venue] } = await pool.query(`
      INSERT INTO venues (id, name, city, address)
      VALUES ($1, $2, $3, $4)
      RETURNING id, name, city, address, created_at AS "createdAt", updated_at AS "updatedAt"
    `, [id, name, city, address]);
    return {
      ...venue,
      createdAt: new Date(venue.createdAt).toISOString(),
      updatedAt: new Date(venue.updatedAt).toISOString(),
    };
  } catch (err) {
    if (err.code === '23505') {
      throw new AppError(409, 'VENUE_EXISTS', `Venue "${name}" in ${city} already exists`);
    }
    throw err;
  }
}

async function updateVenue(venueId, body) {
  assertId(venueId, 'Venue');
  const { rows: [existing] } = await pool.query('SELECT * FROM venues WHERE id = $1', [venueId]);
  if (!existing) throw new AppError(404, 'NOT_FOUND', 'Venue not found');

  const name = body?.name !== undefined ? assertText(body.name, 'name', 1, 150) : existing.name;
  const city = body?.city !== undefined ? assertText(body.city, 'city', 1, 100) : existing.city;
  const address = body?.address !== undefined ? assertText(body.address, 'address', 1, 300) : existing.address;

  try {
    const { rows: [venue] } = await pool.query(`
      UPDATE venues SET name = $2, city = $3, address = $4, updated_at = now()
      WHERE id = $1
      RETURNING id, name, city, address, created_at AS "createdAt", updated_at AS "updatedAt"
    `, [venueId, name, city, address]);
    return {
      ...venue,
      createdAt: new Date(venue.createdAt).toISOString(),
      updatedAt: new Date(venue.updatedAt).toISOString(),
    };
  } catch (err) {
    if (err.code === '23505') {
      throw new AppError(409, 'VENUE_EXISTS', `Venue "${name}" in ${city} already exists`);
    }
    throw err;
  }
}

async function listAdminShows({ eventId, status } = {}) {
  const conditions = [];
  const params = [];
  if (eventId && ID_PATTERN.test(eventId)) {
    params.push(eventId);
    conditions.push(`sh.event_id = $${params.length}`);
  }
  if (status && SHOW_STATUSES.includes(String(status).toUpperCase())) {
    params.push(String(status).toUpperCase());
    conditions.push(`sh.status = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const { rows } = await pool.query(`
    SELECT
      sh.id, sh.event_id AS "eventId", sh.venue_id AS "venueId", sh.label,
      sh.starts_at AS "startsAt", sh.booking_opens_at AS "bookingOpensAt",
      sh.booking_closes_at AS "bookingClosesAt", sh.status,
      sh.seat_rows AS "seatRows", sh.seats_per_row AS "seatsPerRow",
      e.title AS "eventTitle", e.status AS "eventStatus",
      v.name AS "venueName", v.city AS "venueCity",
      COALESCE(inv.total, 0)::int AS total,
      COALESCE(inv.sold, 0)::int AS sold,
      COALESCE(inv.held, 0)::int AS held,
      COALESCE(inv.blocked, 0)::int AS blocked,
      COALESCE(rev.revenue_paise, 0)::bigint AS "revenuePaise"
    FROM shows sh
    JOIN events e ON e.id = sh.event_id
    JOIN venues v ON v.id = sh.venue_id
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE s.status = 'SOLD') AS sold,
        COUNT(*) FILTER (WHERE s.status = 'BLOCKED') AS blocked,
        COUNT(*) FILTER (
          WHERE s.status = 'HELD'
            AND h.status = 'ACTIVE'
            AND h.expires_at > floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint
        ) AS held
      FROM seats s
      LEFT JOIN holds h ON h.id = s.hold_id AND h.show_id = s.show_id
      WHERE s.show_id = sh.id
    ) inv ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(b.price), 0) AS revenue_paise
      FROM bookings b
      WHERE b.show_id = sh.id
    ) rev ON true
    ${where}
    ORDER BY sh.starts_at ASC
  `, params);

  const showIds = rows.map((r) => r.id);
  const tiersByShow = new Map();
  if (showIds.length > 0) {
    const { rows: tiers } = await pool.query(`
      SELECT id, show_id AS "showId", tier_key AS "key", name, price_paise AS "pricePaise",
             row_start AS "rowStart", row_end AS "rowEnd", sort_order AS "sortOrder"
      FROM pricing_tiers
      WHERE show_id = ANY($1::text[])
      ORDER BY sort_order ASC, row_start ASC
    `, [showIds]);
    for (const tier of tiers) {
      let list = tiersByShow.get(tier.showId);
      if (!list) {
        list = [];
        tiersByShow.set(tier.showId, list);
      }
      list.push(tier);
    }
  }

  return rows.map((row) => ({
    ...row,
    available: Math.max(0, row.total - row.sold - row.held - row.blocked),
    startsAt: new Date(row.startsAt).toISOString(),
    bookingOpensAt: new Date(row.bookingOpensAt).toISOString(),
    bookingClosesAt: new Date(row.bookingClosesAt).toISOString(),
    pricingTiers: tiersByShow.get(row.id) || [],
  }));
}

async function createShow(body) {
  const eventId = assertText(body?.eventId, 'eventId', 1, 120);
  const venueId = assertText(body?.venueId, 'venueId', 1, 120);
  if (!ID_PATTERN.test(eventId) || !ID_PATTERN.test(venueId)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid eventId or venueId');
  }
  const label = body?.label ? assertText(body.label, 'label', 1, 120) : null;
  const startsAt = assertDateIso(body?.startsAt, 'startsAt');
  const bookingOpensAt = assertDateIso(body?.bookingOpensAt, 'bookingOpensAt');
  const bookingClosesAt = assertDateIso(body?.bookingClosesAt, 'bookingClosesAt');
  if (new Date(bookingClosesAt) <= new Date(bookingOpensAt)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'bookingClosesAt must be after bookingOpensAt');
  }
  if (new Date(bookingClosesAt).getTime() > new Date(startsAt).getTime() + 6 * 3600 * 1000) {
    throw new AppError(400, 'VALIDATION_ERROR', 'bookingClosesAt cannot be more than 6 hours after startsAt');
  }

  const status = body?.status ? String(body.status).toUpperCase() : 'ON_SALE';
  if (!['SCHEDULED', 'ON_SALE'].includes(status)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'New show status must be SCHEDULED or ON_SALE');
  }

  const seatRows = assertPositiveInt(Number(body?.seatRows), 'seatRows', 26);
  const seatsPerRow = assertPositiveInt(Number(body?.seatsPerRow), 'seatsPerRow', 100);
  const tiers = validateShowTiers(body?.tiers, seatRows);
  const showId = `show_${crypto.randomUUID()}`;

  try {
    const created = await transaction(async (client) => {
      const [{ rowCount: eventOk }, { rowCount: venueOk }] = await Promise.all([
        client.query('SELECT 1 FROM events WHERE id = $1', [eventId]),
        client.query('SELECT 1 FROM venues WHERE id = $1', [venueId]),
      ]);
      if (!eventOk) throw new AppError(404, 'NOT_FOUND', 'Concert not found');
      if (!venueOk) throw new AppError(404, 'NOT_FOUND', 'Venue not found');

      const { rows: [show] } = await client.query(`
        INSERT INTO shows (
          id, event_id, venue_id, label, starts_at, booking_opens_at, booking_closes_at,
          status, seat_rows, seats_per_row
        )
        VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7::timestamptz, $8, $9, $10)
        RETURNING id, event_id AS "eventId", venue_id AS "venueId", label,
                  starts_at AS "startsAt", booking_opens_at AS "bookingOpensAt",
                  booking_closes_at AS "bookingClosesAt", status,
                  seat_rows AS "seatRows", seats_per_row AS "seatsPerRow"
      `, [showId, eventId, venueId, label, startsAt, bookingOpensAt, bookingClosesAt, status, seatRows, seatsPerRow]);

      for (const tier of tiers) {
        await client.query(`
          INSERT INTO pricing_tiers (id, show_id, tier_key, name, price_paise, row_start, row_end, sort_order)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        `, [tier.id, showId, tier.key, tier.name, tier.pricePaise, tier.rowStart, tier.rowEnd, tier.sortOrder]);
      }

      const seatsCreated = await seedSeatsForShow(client, showId, tiers, seatRows, seatsPerRow);
      return {
        ...show,
        startsAt: new Date(show.startsAt).toISOString(),
        bookingOpensAt: new Date(show.bookingOpensAt).toISOString(),
        bookingClosesAt: new Date(show.bookingClosesAt).toISOString(),
        seatsCreated,
        pricingTiers: tiers,
      };
    });
    bumpVersion(showId);
    return created;
  } catch (err) {
    if (err.code === '23505') {
      throw new AppError(409, 'VENUE_SCHEDULE_CONFLICT', 'Another active show is already scheduled at this venue and time.');
    }
    throw err;
  }
}

async function updateShow(showId, body) {
  assertId(showId, 'Show');
  try {
    const updated = await transaction(async (client) => {
      const { rows: [existing] } = await client.query('SELECT * FROM shows WHERE id = $1 FOR UPDATE', [showId]);
      if (!existing) throw new AppError(404, 'NOT_FOUND', 'Show not found');

      const venueId = body?.venueId !== undefined ? assertText(body.venueId, 'venueId', 1, 120) : existing.venue_id;
      const label = body?.label !== undefined
        ? (body.label === null || String(body.label).trim() === '' ? null : assertText(body.label, 'label', 1, 120))
        : existing.label;
      const startsAt = body?.startsAt !== undefined
        ? assertDateIso(body.startsAt, 'startsAt')
        : new Date(existing.starts_at).toISOString();
      const bookingOpensAt = body?.bookingOpensAt !== undefined
        ? assertDateIso(body.bookingOpensAt, 'bookingOpensAt')
        : new Date(existing.booking_opens_at).toISOString();
      const bookingClosesAt = body?.bookingClosesAt !== undefined
        ? assertDateIso(body.bookingClosesAt, 'bookingClosesAt')
        : new Date(existing.booking_closes_at).toISOString();

      if (new Date(bookingClosesAt) <= new Date(bookingOpensAt)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'bookingClosesAt must be after bookingOpensAt');
      }
      if (new Date(bookingClosesAt).getTime() > new Date(startsAt).getTime() + 6 * 3600 * 1000) {
        throw new AppError(400, 'VALIDATION_ERROR', 'bookingClosesAt cannot be more than 6 hours after startsAt');
      }

      const nextStatus = body?.status !== undefined ? String(body.status).toUpperCase() : existing.status;
      if (!SHOW_STATUSES.includes(nextStatus)) {
        throw new AppError(400, 'VALIDATION_ERROR', `Invalid show status: ${nextStatus}`);
      }

      if (venueId !== existing.venue_id) {
        const { rowCount: venueOk } = await client.query('SELECT 1 FROM venues WHERE id = $1', [venueId]);
        if (!venueOk) throw new AppError(404, 'NOT_FOUND', 'Venue not found');
      }

      const now = await nowMs(client);
      if (['CANCELLED', 'ARCHIVED'].includes(nextStatus) && nextStatus !== existing.status) {
        const { rowCount: activeHolds } = await client.query(`
          SELECT 1 FROM holds WHERE show_id = $1 AND status = 'ACTIVE' AND expires_at > $2 LIMIT 1
        `, [showId, now]);
        if (activeHolds > 0) {
          throw new AppError(409, 'ACTIVE_HOLDS_EXIST', 'Cannot cancel or archive a show while active holds exist.');
        }
      }

      const { rows: [show] } = await client.query(`
        UPDATE shows
        SET venue_id = $2, label = $3, starts_at = $4::timestamptz,
            booking_opens_at = $5::timestamptz, booking_closes_at = $6::timestamptz,
            status = $7, updated_at = now()
        WHERE id = $1
        RETURNING id, event_id AS "eventId", venue_id AS "venueId", label,
                  starts_at AS "startsAt", booking_opens_at AS "bookingOpensAt",
                  booking_closes_at AS "bookingClosesAt", status,
                  seat_rows AS "seatRows", seats_per_row AS "seatsPerRow"
      `, [showId, venueId, label, startsAt, bookingOpensAt, bookingClosesAt, nextStatus]);

      const { rows: [bRow] } = await client.query('SELECT COUNT(*)::int AS cnt FROM bookings WHERE show_id = $1', [showId]);
      return {
        ...show,
        startsAt: new Date(show.startsAt).toISOString(),
        bookingOpensAt: new Date(show.bookingOpensAt).toISOString(),
        bookingClosesAt: new Date(show.bookingClosesAt).toISOString(),
        bookingsPreserved: bRow.cnt,
      };
    });
    bumpVersion(showId);
    return updated;
  } catch (err) {
    if (err.code === '23505') {
      throw new AppError(409, 'VENUE_SCHEDULE_CONFLICT', 'Another active show is already scheduled at this venue and time.');
    }
    throw err;
  }
}

async function updatePricingTier(showId, tierId, body) {
  assertId(showId, 'Show');
  assertId(tierId, 'Pricing tier');

  const updated = await transaction(async (client) => {
    const { rows: [show] } = await client.query('SELECT id FROM shows WHERE id = $1 FOR UPDATE', [showId]);
    if (!show) throw new AppError(404, 'NOT_FOUND', 'Show not found');

    const { rows: [tier] } = await client.query(
      'SELECT * FROM pricing_tiers WHERE id = $1 AND show_id = $2 FOR UPDATE',
      [tierId, showId]
    );
    if (!tier) throw new AppError(404, 'NOT_FOUND', 'Pricing tier not found for this show');

    const name = body?.name !== undefined ? assertText(body.name, 'name', 1, 60) : tier.name;
    const pricePaise = body?.pricePaise !== undefined
      ? assertPositiveInt(Number(body.pricePaise), 'pricePaise')
      : tier.price_paise;

    if (pricePaise !== tier.price_paise) {
      // Lock all seats in this tier in venue order so concurrent holds/releases cannot race the check.
      // Lock order matches createHoldInTx (show -> seats) and never locks holds FOR UPDATE (no cycle).
      const { rows: tierSeats } = await client.query(`
        SELECT id, status, hold_expires_at
        FROM seats
        WHERE show_id = $1 AND tier_id = $2
        ORDER BY row_label, number
        FOR UPDATE
      `, [showId, tierId]);
      const now = await nowMs(client);
      const hasLiveHold = tierSeats.some(
        (seat) => seat.status === 'HELD' && seat.hold_expires_at > now
      );
      if (hasLiveHold) {
        throw new AppError(
          409,
          'ACTIVE_HOLDS_EXIST',
          'Cannot change tier price while seats in this tier have active customer holds.'
        );
      }

      const { rows: [nextTier] } = await client.query(`
        UPDATE pricing_tiers
        SET name = $3, price_paise = $4, updated_at = now()
        WHERE id = $1 AND show_id = $2
        RETURNING id, show_id AS "showId", tier_key AS "key", name, price_paise AS "pricePaise",
                  row_start AS "rowStart", row_end AS "rowEnd", sort_order AS "sortOrder"
      `, [tierId, showId, name, pricePaise]);

      // Apply the updated price to every eligible unsold seat, including expired (unswept) HELD seats.
      // Paid SOLD seats and historical bookings retain their recorded purchase prices.
      const res = await client.query(`
        UPDATE seats
        SET price = $3
        WHERE show_id = $1
          AND tier_id = $2
          AND status <> 'SOLD'
          AND (status IN ('AVAILABLE', 'BLOCKED') OR (status = 'HELD' AND hold_expires_at <= $4))
      `, [showId, tierId, pricePaise, now]);
      return { tier: nextTier, updatedSeats: res.rowCount };
    }

    const { rows: [nextTier] } = await client.query(`
      UPDATE pricing_tiers
      SET name = $3, updated_at = now()
      WHERE id = $1 AND show_id = $2
      RETURNING id, show_id AS "showId", tier_key AS "key", name, price_paise AS "pricePaise",
                row_start AS "rowStart", row_end AS "rowEnd", sort_order AS "sortOrder"
    `, [tierId, showId, name]);
    return { tier: nextTier, updatedSeats: 0 };
  });

  bumpVersion(showId);
  return updated;
}

async function updateShowSeats(showId, body) {
  assertId(showId, 'Show');
  const action = String(body?.action || '').toUpperCase();
  if (!['BLOCK', 'UNBLOCK', 'SET_TIER'].includes(action)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'action must be BLOCK, UNBLOCK, or SET_TIER');
  }
  const seatIds = body?.seatIds;
  if (!Array.isArray(seatIds) || seatIds.length === 0 || seatIds.length > 200) {
    throw new AppError(400, 'VALIDATION_ERROR', 'seatIds must contain 1 to 200 seat IDs');
  }
  const seen = new Set();
  for (const id of seatIds) {
    if (typeof id !== 'string' || !SEAT_ID_PATTERN.test(id) || seen.has(id)) {
      throw new AppError(400, 'VALIDATION_ERROR', `Invalid or duplicate seat ID: ${String(id)}`);
    }
    seen.add(id);
  }

  const result = await transaction(async (client) => {
    const { rows: [show] } = await client.query('SELECT id FROM shows WHERE id = $1 FOR UPDATE', [showId]);
    if (!show) throw new AppError(404, 'NOT_FOUND', 'Show not found');

    let targetTier = null;
    if (action === 'SET_TIER') {
      const tierId = assertText(body?.tierId, 'tierId', 1, 120);
      const { rows: [tier] } = await client.query(
        'SELECT id, name, price_paise FROM pricing_tiers WHERE id = $1 AND show_id = $2',
        [tierId, showId]
      );
      if (!tier) throw new AppError(404, 'NOT_FOUND', 'Target pricing tier not found for this show');
      targetTier = tier;
    }

    const { rows: seats } = await client.query(`
      SELECT id, status, hold_expires_at FROM seats
      WHERE show_id = $1 AND id = ANY($2::text[])
      ORDER BY row_label, number FOR UPDATE
    `, [showId, seatIds]);
    if (seats.length !== seatIds.length) {
      const found = new Set(seats.map((s) => s.id));
      const missing = seatIds.filter((id) => !found.has(id));
      throw new AppError(404, 'NOT_FOUND', `Unknown seat(s): ${missing.join(', ')}`);
    }

    const now = await nowMs(client);
    const unsafe = seats.filter((s) => s.status === 'SOLD' ||
      (s.status === 'HELD' && s.hold_expires_at > now)).map((s) => s.id);
    if (unsafe.length > 0) {
      throw new AppError(
        409,
        'UNSAFE_SEAT_CHANGE',
        `Cannot modify held or sold seat(s): ${unsafe.join(', ')}`,
        { unsafeSeatIds: unsafe }
      );
    }

    // Only detach the expired seats already locked in venue order. A late
    // cancellation of their former hold cannot change the new assignment.
    if (seats.some((seat) => seat.status === 'HELD')) {
      await client.query(`
        UPDATE seats s SET status = 'AVAILABLE', hold_id = NULL, hold_expires_at = NULL,
                           price = pt.price_paise
        FROM pricing_tiers pt
        WHERE s.show_id = $1 AND s.id = ANY($2::text[]) AND s.status = 'HELD'
          AND pt.show_id = s.show_id AND pt.id = s.tier_id
      `, [showId, seatIds]);
    }

    if (action === 'BLOCK') {
      await client.query(`
        UPDATE seats SET status = 'BLOCKED' WHERE show_id = $1 AND id = ANY($2::text[])
      `, [showId, seatIds]);
    } else if (action === 'UNBLOCK') {
      await client.query(`
        UPDATE seats SET status = 'AVAILABLE' WHERE show_id = $1 AND id = ANY($2::text[])
      `, [showId, seatIds]);
    } else if (action === 'SET_TIER') {
      await client.query(`
        UPDATE seats SET tier_id = $3, price = $4
        WHERE show_id = $1 AND id = ANY($2::text[])
      `, [showId, seatIds, targetTier.id, targetTier.price_paise]);
    }

    return { showId, action, updatedCount: seatIds.length, seatIds };
  });

  bumpVersion(showId);
  return result;
}

async function getShowInventory(showId) {
  assertId(showId, 'Show');
  const { rows: [show] } = await pool.query(`
    SELECT
      floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint AS server_time,
      sh.id, sh.label, sh.status, sh.starts_at AS "startsAt",
      sh.seat_rows AS "seatRows", sh.seats_per_row AS "seatsPerRow",
      e.title AS "eventTitle", v.name AS "venueName", v.city AS "venueCity"
    FROM shows sh
    JOIN events e ON e.id = sh.event_id
    JOIN venues v ON v.id = sh.venue_id
    WHERE sh.id = $1
  `, [showId]);
  if (!show) throw new AppError(404, 'NOT_FOUND', 'Show not found');

  const now = show.server_time;
  const [{ rows: seats }, { rows: tiers }] = await Promise.all([
    pool.query(`
      SELECT s.id, s.row_label AS row, s.number, s.price AS "pricePaise",
             s.tier_id AS "tierId", pt.name AS "tierName", s.status,
             CASE WHEN s.status = 'HELD' AND h.status = 'ACTIVE' AND h.expires_at > $2 THEN true ELSE false END AS "liveHold"
      FROM seats s
      JOIN pricing_tiers pt ON pt.id = s.tier_id AND pt.show_id = s.show_id
      LEFT JOIN holds h ON h.id = s.hold_id AND h.show_id = s.show_id
      WHERE s.show_id = $1
      ORDER BY s.row_label ASC, s.number ASC
    `, [showId, now]),
    pool.query(`
      SELECT id, tier_key AS "key", name, price_paise AS "pricePaise",
             row_start AS "rowStart", row_end AS "rowEnd", sort_order AS "sortOrder"
      FROM pricing_tiers
      WHERE show_id = $1
      ORDER BY sort_order ASC, row_start ASC
    `, [showId]),
  ]);

  const counts = { total: seats.length, available: 0, held: 0, sold: 0, blocked: 0 };
  for (const s of seats) {
    if (s.status === 'HELD' && !s.liveHold) s.status = 'AVAILABLE';
    if (s.status === 'SOLD') counts.sold += 1;
    else if (s.status === 'BLOCKED') counts.blocked += 1;
    else if (s.status === 'HELD' && s.liveHold) counts.held += 1;
    else counts.available += 1;
  }

  return {
    show: {
      id: show.id,
      label: show.label,
      status: show.status,
      startsAt: new Date(show.startsAt).toISOString(),
      seatRows: show.seatRows,
      seatsPerRow: show.seatsPerRow,
      eventTitle: show.eventTitle,
      venueName: show.venueName,
      venueCity: show.venueCity,
    },
    counts,
    pricingTiers: tiers,
    seats,
  };
}

async function listAdminBookings({ q, showId, eventId, status = 'PAID', page = 1, pageSize = 20 } = {}) {
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const safePageSize = Math.min(100, Math.max(1, Number.parseInt(pageSize, 10) || 20));
  const normalizedStatus = String(status || 'PAID').toUpperCase();
  if (!HOLD_FILTER_STATUSES.has(normalizedStatus)) {
    throw new AppError(400, 'VALIDATION_ERROR', `Invalid status filter: ${normalizedStatus}`);
  }

  const conditions = [];
  const params = [];

  const effectiveStatus = `CASE WHEN h.status = 'ACTIVE'
    AND h.expires_at <= floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint
    THEN 'EXPIRED' ELSE h.status END`;
  if (normalizedStatus !== 'ALL') {
    params.push(normalizedStatus);
    conditions.push(`${effectiveStatus} = $${params.length}`);
  }
  if (showId && ID_PATTERN.test(showId)) {
    params.push(showId);
    conditions.push(`h.show_id = $${params.length}`);
  }
  if (eventId && ID_PATTERN.test(eventId)) {
    params.push(eventId);
    conditions.push(`sh.event_id = $${params.length}`);
  }
  if (typeof q === 'string' && q.trim()) {
    params.push(`%${q.trim().toLowerCase()}%`);
    const p = `$${params.length}`;
    conditions.push(`(
      lower(COALESCE(h.booking_reference, '')) LIKE ${p}
      OR lower(COALESCE(h.payment_reference, '')) LIKE ${p}
      OR lower(h.id) LIKE ${p}
      OR lower(u.full_name) LIKE ${p}
      OR lower(COALESCE(u.email, '')) LIKE ${p}
      OR EXISTS (
        SELECT 1 FROM bookings bq
        WHERE bq.hold_id = h.id AND lower(bq.ticket_code) LIKE ${p}
      )
    )`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRes = await pool.query(`
    SELECT COUNT(*)::int AS total
    FROM holds h
    JOIN users u ON u.id = h.user_id
    JOIN shows sh ON sh.id = h.show_id
    ${where}
  `, params);
  const total = countRes.rows[0].total;
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const offset = (safePage - 1) * safePageSize;

  const listParams = [...params, safePageSize, offset];
  const { rows } = await pool.query(`
    SELECT
      h.id AS "holdId",
      h.show_id AS "showId",
      ${effectiveStatus} AS status,
      h.total AS "totalPaise",
      h.booking_reference AS "bookingReference",
      h.payment_reference AS "paymentReference",
      h.created_at AS "createdAt",
      h.expires_at AS "expiresAt",
      u.full_name AS "customerName",
      u.email AS "customerEmail",
      u.archived AS "customerArchived",
      e.id AS "eventId",
      e.title AS "eventTitle",
      sh.label AS "showLabel",
      sh.starts_at AS "showStartsAt",
      v.name AS "venueName",
      v.city AS "venueCity",
      COALESCE(
        (SELECT array_agg(hs.seat_id ORDER BY hs.seat_id) FROM hold_seats hs WHERE hs.hold_id = h.id),
        ARRAY[]::text[]
      ) AS "seatIds",
      COALESCE(
        (SELECT array_agg(b.ticket_code ORDER BY b.seat_id) FROM bookings b WHERE b.hold_id = h.id),
        ARRAY[]::text[]
      ) AS "ticketCodes"
    FROM holds h
    JOIN users u ON u.id = h.user_id
    JOIN shows sh ON sh.id = h.show_id
    JOIN events e ON e.id = sh.event_id
    JOIN venues v ON v.id = sh.venue_id
    ${where}
    ORDER BY h.created_at DESC
    LIMIT $${listParams.length - 1} OFFSET $${listParams.length}
  `, listParams);

  return {
    items: rows.map((row) => ({
      ...row,
      showStartsAt: new Date(row.showStartsAt).toISOString(),
    })),
    total,
    page: safePage,
    pageSize: safePageSize,
    totalPages,
  };
}

module.exports = {
  getOverview,
  listAdminConcerts,
  createConcert,
  updateConcert,
  listAdminVenues,
  createVenue,
  updateVenue,
  listAdminShows,
  createShow,
  updateShow,
  updatePricingTier,
  updateShowSeats,
  getShowInventory,
  listAdminBookings,
};
