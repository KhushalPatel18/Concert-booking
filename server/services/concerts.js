const { pool } = require('../db');
const { AppError } = require('../errors');

function parseValidCalendarDate(raw) {
  const trimmed = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return trimmed;
}

function computeShowBookability(row, nowMs, availableCount) {
  const opensMs = new Date(row.booking_opens_at).getTime();
  const closesMs = new Date(row.booking_closes_at).getTime();
  const eventStatus = row.event_status;
  const showStatus = row.show_status ?? row.status;

  if (eventStatus === 'CANCELLED' || showStatus === 'CANCELLED') {
    return { bookable: false, bookingReason: 'CANCELLED' };
  }
  if (eventStatus !== 'PUBLISHED' || showStatus === 'ARCHIVED') {
    return { bookable: false, bookingReason: 'UNAVAILABLE' };
  }
  if (showStatus === 'SOLD_OUT' || availableCount <= 0) {
    return { bookable: false, bookingReason: 'SOLD_OUT' };
  }
  if (showStatus === 'SCHEDULED' && nowMs < opensMs) {
    return { bookable: false, bookingReason: 'BOOKING_NOT_OPEN' };
  }
  if (nowMs < opensMs) {
    return { bookable: false, bookingReason: 'BOOKING_NOT_OPEN' };
  }
  if (nowMs > closesMs) {
    return { bookable: false, bookingReason: 'BOOKING_CLOSED' };
  }
  if (showStatus !== 'ON_SALE') {
    return { bookable: false, bookingReason: 'UNAVAILABLE' };
  }
  return { bookable: true, bookingReason: null };
}

function deriveDisplayStatus(showRow, bookability, availableCount) {
  if (showRow.event_status === 'CANCELLED' || showRow.show_status === 'CANCELLED') {
    return 'CANCELLED';
  }
  if (showRow.show_status === 'SOLD_OUT' || availableCount <= 0) {
    return 'SOLD_OUT';
  }
  if (bookability.bookingReason === 'BOOKING_NOT_OPEN') {
    return 'UPCOMING';
  }
  if (bookability.bookingReason === 'BOOKING_CLOSED') {
    return 'CLOSED';
  }
  if (bookability.bookable) {
    return 'ON_SALE';
  }
  return showRow.show_status;
}

async function listPublicVenues() {
  const { rows } = await pool.query(`
    SELECT id, name, city, address
    FROM venues
    ORDER BY city ASC, name ASC
  `);
  return rows;
}

async function listConcerts({ q, city, genre, date, featured } = {}) {
  const conditions = ["e.status IN ('PUBLISHED', 'CANCELLED')"];
  const params = [];

  if (featured === true || featured === 'true') {
    conditions.push('e.featured = true');
  }

  if (typeof genre === 'string' && genre.trim()) {
    params.push(genre.trim().toLowerCase());
    conditions.push(`lower(e.genre) = $${params.length}`);
  }

  if (typeof q === 'string' && q.trim()) {
    params.push(`%${q.trim().toLowerCase()}%`);
    const p = `$${params.length}`;
    conditions.push(`(
      lower(e.title) LIKE ${p}
      OR lower(e.artist) LIKE ${p}
      OR lower(e.genre) LIKE ${p}
      OR lower(e.description) LIKE ${p}
      OR EXISTS (
        SELECT 1 FROM shows sx
        JOIN venues vx ON vx.id = sx.venue_id
        WHERE sx.event_id = e.id
          AND sx.status <> 'ARCHIVED'
          AND (lower(vx.name) LIKE ${p} OR lower(vx.city) LIKE ${p})
      )
    )`);
  }

  if (typeof city === 'string' && city.trim()) {
    params.push(city.trim().toLowerCase());
    conditions.push(`EXISTS (
      SELECT 1 FROM shows sc
      JOIN venues vc ON vc.id = sc.venue_id
      WHERE sc.event_id = e.id
        AND sc.status <> 'ARCHIVED'
        AND lower(vc.city) = $${params.length}
    )`);
  }

  if (typeof date === 'string' && date.trim()) {
    const validDate = parseValidCalendarDate(date);
    if (!validDate) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Enter a valid calendar date in YYYY-MM-DD format.');
    }
    params.push(validDate);
    conditions.push(`EXISTS (
      SELECT 1 FROM shows sd
      WHERE sd.event_id = e.id
        AND sd.status <> 'ARCHIVED'
        AND (sd.starts_at AT TIME ZONE 'UTC')::date = $${params.length}::date
    )`);
  }

  const { rows: events } = await pool.query(`
    SELECT
      floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint AS server_time,
      e.id, e.slug, e.title, e.artist, e.genre, e.description,
      e.poster_url AS "posterUrl", e.featured, e.status
    FROM events e
    WHERE ${conditions.join(' AND ')}
    ORDER BY e.featured DESC, e.title ASC
  `, params);

  const nowMs = events[0]?.server_time ?? Date.now();
  const eventIds = events.map((e) => e.id);

  let showRows = [];
  if (eventIds.length > 0) {
    const res = await pool.query(`
      SELECT
        sh.id, sh.event_id, sh.venue_id, sh.label, sh.starts_at,
        sh.booking_opens_at, sh.booking_closes_at, sh.status AS show_status,
        e.status AS event_status,
        v.name AS venue_name, v.city AS venue_city, v.address AS venue_address,
        COALESCE(inv.total, 0)::int AS total_seats,
        COALESCE(inv.available, 0)::int AS available_seats,
        COALESCE(inv.sold, 0)::int AS sold_seats,
        COALESCE(inv.held, 0)::int AS held_seats,
        COALESCE(inv.blocked, 0)::int AS blocked_seats,
        inv.min_price_paise::int AS min_price_paise,
        inv.max_price_paise::int AS max_price_paise
      FROM shows sh
      JOIN events e ON e.id = sh.event_id
      JOIN venues v ON v.id = sh.venue_id
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*) AS total,
          COUNT(*) FILTER (WHERE s.status = 'SOLD') AS sold,
          COUNT(*) FILTER (WHERE s.status = 'BLOCKED') AS blocked,
          COUNT(*) FILTER (WHERE s.status = 'HELD' AND h.status = 'ACTIVE' AND h.expires_at > $2) AS held,
          COUNT(*) FILTER (
            WHERE s.status = 'AVAILABLE'
               OR (s.status = 'HELD' AND (h.id IS NULL OR h.status <> 'ACTIVE' OR h.expires_at <= $2))
          ) AS available,
          MIN(s.price) AS min_price_paise,
          MAX(s.price) AS max_price_paise
        FROM seats s
        LEFT JOIN holds h ON h.id = s.hold_id
        WHERE s.show_id = sh.id
      ) inv ON true
      WHERE sh.event_id = ANY($1::text[])
        AND sh.status <> 'ARCHIVED'
      ORDER BY sh.starts_at ASC
    `, [eventIds, nowMs]);
    showRows = res.rows;
  }

  const showsByEvent = new Map();
  for (const row of showRows) {
    const bookability = computeShowBookability(row, nowMs, row.available_seats);
    const displayStatus = deriveDisplayStatus(row, bookability, row.available_seats);
    const showObj = {
      id: row.id,
      label: row.label,
      startsAt: new Date(row.starts_at).toISOString(),
      bookingOpensAt: new Date(row.booking_opens_at).toISOString(),
      bookingClosesAt: new Date(row.booking_closes_at).toISOString(),
      status: row.show_status,
      displayStatus,
      bookable: bookability.bookable,
      bookingReason: bookability.bookingReason,
      venue: {
        id: row.venue_id,
        name: row.venue_name,
        city: row.venue_city,
        address: row.venue_address,
      },
      availability: {
        total: row.total_seats,
        available: row.available_seats,
        held: row.held_seats,
        sold: row.sold_seats,
        blocked: row.blocked_seats,
      },
      priceRangePaise:
        row.min_price_paise !== null
          ? { min: row.min_price_paise, max: row.max_price_paise }
          : null,
    };
    let list = showsByEvent.get(row.event_id);
    if (!list) {
      list = [];
      showsByEvent.set(row.event_id, list);
    }
    list.push(showObj);
  }

  const concerts = events.map((event) => {
    const shows = showsByEvent.get(event.id) || [];
    const prices = shows.map((s) => s.priceRangePaise).filter(Boolean);
    const cities = [...new Set(shows.map((s) => s.venue.city))];
    const totalAvailable = shows.reduce((sum, s) => sum + (s.bookable ? s.availability.available : 0), 0);
    const hasBookable = shows.some((s) => s.bookable);
    let availabilityLabel = 'UNAVAILABLE';
    if (event.status === 'CANCELLED') {
      availabilityLabel = 'CANCELLED';
    } else if (hasBookable) {
      availabilityLabel = totalAvailable <= 20 ? 'LOW' : 'AVAILABLE';
    } else if (shows.length > 0 && shows.every((s) => s.displayStatus === 'SOLD_OUT')) {
      availabilityLabel = 'SOLD_OUT';
    } else if (shows.length > 0 && shows.every((s) => s.displayStatus === 'CANCELLED')) {
      availabilityLabel = 'CANCELLED';
    }

    const nextShow = shows.find((s) => s.bookable) || shows[0] || null;

    return {
      id: event.id,
      slug: event.slug,
      title: event.title,
      artist: event.artist,
      genre: event.genre,
      description: event.description,
      posterUrl: event.posterUrl,
      featured: event.featured,
      status: event.status,
      showCount: shows.length,
      cities,
      nextShowAt: nextShow?.startsAt ?? null,
      nextVenue: nextShow?.venue ?? null,
      totalAvailable,
      availabilityLabel,
      priceRangePaise: prices.length
        ? {
            min: Math.min(...prices.map((p) => p.min)),
            max: Math.max(...prices.map((p) => p.max)),
          }
        : null,
      shows,
    };
  });

  concerts.sort((a, b) => {
    if (a.featured !== b.featured) return a.featured ? -1 : 1;
    if (a.nextShowAt && b.nextShowAt) return a.nextShowAt.localeCompare(b.nextShowAt);
    return a.title.localeCompare(b.title);
  });

  const [cityRes, genreRes] = await Promise.all([
    pool.query(`
      SELECT DISTINCT v.city
      FROM venues v
      JOIN shows s ON s.venue_id = v.id
      JOIN events e ON e.id = s.event_id
      WHERE e.status IN ('PUBLISHED', 'CANCELLED') AND s.status <> 'ARCHIVED'
      ORDER BY v.city ASC
    `),
    pool.query(`
      SELECT DISTINCT e.genre
      FROM events e
      WHERE e.status IN ('PUBLISHED', 'CANCELLED')
      ORDER BY e.genre ASC
    `),
  ]);

  return {
    concerts,
    filters: {
      cities: cityRes.rows.map((r) => r.city),
      genres: genreRes.rows.map((r) => r.genre),
    },
  };
}

async function getConcertByIdOrSlug(idOrSlug) {
  if (typeof idOrSlug !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(idOrSlug)) {
    throw new AppError(404, 'NOT_FOUND', 'Concert not found');
  }

  const { rows: [event] } = await pool.query(`
    SELECT
      floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint AS server_time,
      id, slug, title, artist, genre, description,
      poster_url AS "posterUrl", featured, status
    FROM events
    WHERE (id = $1 OR slug = $1)
      AND status IN ('PUBLISHED', 'CANCELLED')
  `, [idOrSlug]);

  if (!event) {
    throw new AppError(404, 'NOT_FOUND', 'Concert not found');
  }

  const nowMs = event.server_time;
  const { rows: showRows } = await pool.query(`
    SELECT
      sh.id, sh.event_id, sh.venue_id, sh.label, sh.starts_at,
      sh.booking_opens_at, sh.booking_closes_at, sh.status AS show_status,
      sh.seat_rows, sh.seats_per_row,
      e.status AS event_status,
      v.name AS venue_name, v.city AS venue_city, v.address AS venue_address,
      COALESCE(inv.total, 0)::int AS total_seats,
      COALESCE(inv.available, 0)::int AS available_seats,
      COALESCE(inv.sold, 0)::int AS sold_seats,
      COALESCE(inv.held, 0)::int AS held_seats,
      COALESCE(inv.blocked, 0)::int AS blocked_seats,
      inv.min_price_paise::int AS min_price_paise,
      inv.max_price_paise::int AS max_price_paise
    FROM shows sh
    JOIN events e ON e.id = sh.event_id
    JOIN venues v ON v.id = sh.venue_id
    LEFT JOIN LATERAL (
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE s.status = 'SOLD') AS sold,
        COUNT(*) FILTER (WHERE s.status = 'BLOCKED') AS blocked,
        COUNT(*) FILTER (WHERE s.status = 'HELD' AND h.status = 'ACTIVE' AND h.expires_at > $2) AS held,
        COUNT(*) FILTER (
          WHERE s.status = 'AVAILABLE'
             OR (s.status = 'HELD' AND (h.id IS NULL OR h.status <> 'ACTIVE' OR h.expires_at <= $2))
        ) AS available,
        MIN(s.price) AS min_price_paise,
        MAX(s.price) AS max_price_paise
      FROM seats s
      LEFT JOIN holds h ON h.id = s.hold_id
      WHERE s.show_id = sh.id
    ) inv ON true
    WHERE sh.event_id = $1
      AND sh.status <> 'ARCHIVED'
    ORDER BY sh.starts_at ASC
  `, [event.id, nowMs]);

  const showIds = showRows.map((r) => r.id);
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

  const shows = showRows.map((row) => {
    const bookability = computeShowBookability(row, nowMs, row.available_seats);
    const displayStatus = deriveDisplayStatus(row, bookability, row.available_seats);
    return {
      id: row.id,
      label: row.label,
      startsAt: new Date(row.starts_at).toISOString(),
      bookingOpensAt: new Date(row.booking_opens_at).toISOString(),
      bookingClosesAt: new Date(row.booking_closes_at).toISOString(),
      status: row.show_status,
      displayStatus,
      bookable: bookability.bookable,
      bookingReason: bookability.bookingReason,
      seatRows: row.seat_rows,
      seatsPerRow: row.seats_per_row,
      venue: {
        id: row.venue_id,
        name: row.venue_name,
        city: row.venue_city,
        address: row.venue_address,
      },
      availability: {
        total: row.total_seats,
        available: row.available_seats,
        held: row.held_seats,
        sold: row.sold_seats,
        blocked: row.blocked_seats,
      },
      priceRangePaise:
        row.min_price_paise !== null
          ? { min: row.min_price_paise, max: row.max_price_paise }
          : null,
      pricingTiers: tiersByShow.get(row.id) || [],
    };
  });

  const prices = shows.map((s) => s.priceRangePaise).filter(Boolean);
  return {
    id: event.id,
    slug: event.slug,
    title: event.title,
    artist: event.artist,
    genre: event.genre,
    description: event.description,
    posterUrl: event.posterUrl,
    featured: event.featured,
    status: event.status,
    priceRangePaise: prices.length
      ? {
          min: Math.min(...prices.map((p) => p.min)),
          max: Math.max(...prices.map((p) => p.max)),
        }
      : null,
    shows,
  };
}

async function getShowById(showId) {
  if (typeof showId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(showId)) {
    throw new AppError(404, 'NOT_FOUND', 'Show not found');
  }

  const { rows: [row] } = await pool.query(`
    SELECT
      floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint AS server_time,
      sh.id, sh.event_id, sh.venue_id, sh.label, sh.starts_at,
      sh.booking_opens_at, sh.booking_closes_at, sh.status AS show_status,
      sh.seat_rows, sh.seats_per_row,
      e.slug AS event_slug, e.title AS event_title, e.artist AS event_artist,
      e.genre AS event_genre, e.poster_url AS event_poster_url, e.status AS event_status,
      v.name AS venue_name, v.city AS venue_city, v.address AS venue_address
    FROM shows sh
    JOIN events e ON e.id = sh.event_id
    JOIN venues v ON v.id = sh.venue_id
    WHERE sh.id = $1
      AND e.status IN ('PUBLISHED', 'CANCELLED')
      AND sh.status <> 'ARCHIVED'
  `, [showId]);

  if (!row) {
    throw new AppError(404, 'NOT_FOUND', 'Show not found');
  }

  const nowMs = row.server_time;
  const [{ rows: [inv] }, { rows: pricingTiers }] = await Promise.all([
    pool.query(`
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE s.status = 'SOLD') AS sold,
        COUNT(*) FILTER (WHERE s.status = 'BLOCKED') AS blocked,
        COUNT(*) FILTER (WHERE s.status = 'HELD' AND h.status = 'ACTIVE' AND h.expires_at > $2) AS held,
        COUNT(*) FILTER (
          WHERE s.status = 'AVAILABLE'
             OR (s.status = 'HELD' AND (h.id IS NULL OR h.status <> 'ACTIVE' OR h.expires_at <= $2))
        ) AS available,
        MIN(s.price)::int AS min_price_paise,
        MAX(s.price)::int AS max_price_paise
      FROM seats s
      LEFT JOIN holds h ON h.id = s.hold_id
      WHERE s.show_id = $1
    `, [showId, nowMs]),
    pool.query(`
      SELECT id, tier_key AS "key", name, price_paise AS "pricePaise",
             row_start AS "rowStart", row_end AS "rowEnd", sort_order AS "sortOrder"
      FROM pricing_tiers
      WHERE show_id = $1
      ORDER BY sort_order ASC, row_start ASC
    `, [showId]),
  ]);

  const bookability = computeShowBookability(row, nowMs, inv.available);
  return {
    id: row.id,
    label: row.label,
    startsAt: new Date(row.starts_at).toISOString(),
    bookingOpensAt: new Date(row.booking_opens_at).toISOString(),
    bookingClosesAt: new Date(row.booking_closes_at).toISOString(),
    status: row.show_status,
    displayStatus: deriveDisplayStatus(row, bookability, inv.available),
    bookable: bookability.bookable,
    bookingReason: bookability.bookingReason,
    seatRows: row.seat_rows,
    seatsPerRow: row.seats_per_row,
    event: {
      id: row.event_id,
      slug: row.event_slug,
      title: row.event_title,
      artist: row.event_artist,
      genre: row.event_genre,
      posterUrl: row.event_poster_url,
      status: row.event_status,
    },
    venue: {
      id: row.venue_id,
      name: row.venue_name,
      city: row.venue_city,
      address: row.venue_address,
    },
    availability: {
      total: inv.total,
      available: inv.available,
      held: inv.held,
      sold: inv.sold,
      blocked: inv.blocked,
    },
    priceRangePaise:
      inv.min_price_paise !== null
        ? { min: inv.min_price_paise, max: inv.max_price_paise }
        : null,
    pricingTiers,
  };
}

async function assertPublicShowExists(showId) {
  if (typeof showId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(showId)) {
    throw new AppError(404, 'NOT_FOUND', 'Show not found');
  }
  const { rowCount } = await pool.query(`
    SELECT 1
    FROM shows sh
    JOIN events e ON e.id = sh.event_id
    WHERE sh.id = $1 AND e.status IN ('PUBLISHED', 'CANCELLED') AND sh.status <> 'ARCHIVED'
  `, [showId]);
  if (!rowCount) {
    throw new AppError(404, 'NOT_FOUND', 'Show not found');
  }
}

module.exports = {
  computeShowBookability,
  deriveDisplayStatus,
  listPublicVenues,
  listConcerts,
  getConcertByIdOrSlug,
  getShowById,
  assertPublicShowExists,
};
