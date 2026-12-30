const { pool, transaction } = require('./db');
const config = require('./config');
const { DEFAULT_VENUE_ID, DEFAULT_EVENT_ID, DEFAULT_SHOW_ID } = require('./constants');

function defaultRowsAndTiers(seatRows) {
  const safeRows = Math.min(26, Math.max(1, seatRows));
  const endChar = String.fromCharCode(64 + safeRows);
  if (safeRows <= 2) {
    return [{ id: 'tier_default_premium', key: 'premium', name: 'Premium', pricePaise: 500000, rowStart: 'A', rowEnd: endChar, sortOrder: 1 }];
  }
  if (safeRows <= 5) {
    return [
      { id: 'tier_default_premium', key: 'premium', name: 'Premium', pricePaise: 500000, rowStart: 'A', rowEnd: 'B', sortOrder: 1 },
      { id: 'tier_default_standard', key: 'standard', name: 'Standard', pricePaise: 300000, rowStart: 'C', rowEnd: endChar, sortOrder: 2 },
    ];
  }
  return [
    { id: 'tier_default_premium', key: 'premium', name: 'Premium', pricePaise: 500000, rowStart: 'A', rowEnd: 'B', sortOrder: 1 },
    { id: 'tier_default_standard', key: 'standard', name: 'Standard', pricePaise: 300000, rowStart: 'C', rowEnd: 'E', sortOrder: 2 },
    { id: 'tier_default_economy', key: 'economy', name: 'Economy', pricePaise: 150000, rowStart: 'F', rowEnd: endChar, sortOrder: 3 },
  ];
}

// 6 fictional concerts across distinct Indian cities, venues, genres, dates, and realistic INR paise pricing.
const CATALOG = [
  {
    venue: {
      id: DEFAULT_VENUE_ID,
      name: 'Indira Dome Arena',
      city: 'Mumbai',
      address: 'Plot 14, Worli Seaface Promenade, Mumbai 400018',
    },
    event: {
      id: DEFAULT_EVENT_ID,
      slug: 'aurora-pulse-live',
      title: 'Aurora Pulse: Live in Concert',
      artist: 'The Neon Meridian',
      genre: 'Electronic',
      description: 'An expansive audiovisual arena show blending analog synths, live percussion, and full-dome projection design.',
      posterUrl: '/posters/aurora-pulse.svg',
      featured: true,
      status: 'PUBLISHED',
    },
    shows: [
      {
        id: DEFAULT_SHOW_ID,
        label: 'Opening Night — Main Arena',
        dayOffset: 14,
        hourUtc: 14,
        seatRows: config.SEAT_ROWS,
        seatsPerRow: config.SEATS_PER_ROW,
        status: 'ON_SALE',
        tiers: defaultRowsAndTiers(config.SEAT_ROWS),
      },
    ],
  },
  {
    venue: {
      id: 'venue_chowdiah_hall',
      name: 'Chowdiah Symphony Hall',
      city: 'Bengaluru',
      address: '16th Cross, Vyalikaval, Malleshwaram, Bengaluru 560003',
    },
    event: {
      id: 'evt_monsoon_ragas',
      slug: 'monsoon-ragas',
      title: 'Monsoon Ragas',
      artist: 'Ananya Rao Collective',
      genre: 'Classical Fusion',
      description: 'An evocative evening weaving Hindustani classical ragas with chamber strings and subtle ambient textures.',
      posterUrl: '/posters/monsoon-ragas.svg',
      featured: true,
      status: 'PUBLISHED',
    },
    shows: [
      {
        id: 'show_monsoon_ragas_1',
        label: 'Saturday Matinee',
        dayOffset: 19,
        hourUtc: 10,
        seatRows: 8,
        seatsPerRow: 20,
        status: 'ON_SALE',
        tiers: [
          { id: 'tier_mr1_premium', key: 'premium', name: 'Premium', pricePaise: 350000, rowStart: 'A', rowEnd: 'B', sortOrder: 1 },
          { id: 'tier_mr1_standard', key: 'standard', name: 'Standard', pricePaise: 200000, rowStart: 'C', rowEnd: 'E', sortOrder: 2 },
          { id: 'tier_mr1_economy', key: 'economy', name: 'Economy', pricePaise: 95000, rowStart: 'F', rowEnd: 'H', sortOrder: 3 },
        ],
      },
      {
        id: 'show_monsoon_ragas_2',
        label: 'Saturday Evening Finale',
        dayOffset: 19,
        hourUtc: 14,
        seatRows: 8,
        seatsPerRow: 20,
        status: 'ON_SALE',
        tiers: [
          { id: 'tier_mr2_premium', key: 'premium', name: 'Premium', pricePaise: 400000, rowStart: 'A', rowEnd: 'B', sortOrder: 1 },
          { id: 'tier_mr2_standard', key: 'standard', name: 'Standard', pricePaise: 240000, rowStart: 'C', rowEnd: 'E', sortOrder: 2 },
          { id: 'tier_mr2_economy', key: 'economy', name: 'Economy', pricePaise: 120000, rowStart: 'F', rowEnd: 'H', sortOrder: 3 },
        ],
      },
    ],
  },
  {
    venue: {
      id: 'venue_siri_fort',
      name: 'Siri Fort Auditorium',
      city: 'New Delhi',
      address: 'August Kranti Marg, Asian Games Village, New Delhi 110049',
    },
    event: {
      id: 'evt_velvet_riot',
      slug: 'velvet-riot-world-tour',
      title: 'Velvet Riot World Tour',
      artist: 'Static Harbour',
      genre: 'Indie Rock',
      description: 'Soaring guitar hooks, driving basslines, and full-band arrangements celebrating the release of Velvet Riot.',
      posterUrl: '/posters/velvet-riot.svg',
      featured: true,
      status: 'PUBLISHED',
    },
    shows: [
      {
        id: 'show_velvet_riot_1',
        label: 'Delhi Tour Stop',
        dayOffset: 24,
        hourUtc: 13,
        seatRows: 6,
        seatsPerRow: 16,
        status: 'ON_SALE',
        tiers: [
          { id: 'tier_vr1_vip', key: 'vip', name: 'VIP Front', pricePaise: 450000, rowStart: 'A', rowEnd: 'B', sortOrder: 1 },
          { id: 'tier_vr1_floor', key: 'floor', name: 'Main Floor', pricePaise: 250000, rowStart: 'C', rowEnd: 'D', sortOrder: 2 },
          { id: 'tier_vr1_balcony', key: 'balcony', name: 'Balcony', pricePaise: 125000, rowStart: 'E', rowEnd: 'F', sortOrder: 3 },
        ],
      },
    ],
  },
  {
    venue: {
      id: 'venue_shilpakala',
      name: 'Shilpakala Atrium',
      city: 'Hyderabad',
      address: 'Madhapur HITEC City Road, Hyderabad 500081',
    },
    event: {
      id: 'evt_midnight_brass',
      slug: 'midnight-brass-sessions',
      title: 'Midnight Brass Sessions',
      artist: 'The Deccan Quartet',
      genre: 'Jazz',
      description: 'Intimate late-evening improvisations featuring tenor saxophone, upright bass, Rhodes keys, and brushed drums.',
      posterUrl: '/posters/midnight-brass.svg',
      featured: false,
      status: 'PUBLISHED',
    },
    shows: [
      {
        id: 'show_midnight_brass_1',
        label: 'Late Set',
        dayOffset: 29,
        hourUtc: 15,
        seatRows: 6,
        seatsPerRow: 14,
        status: 'ON_SALE',
        tiers: [
          { id: 'tier_mb1_front', key: 'front', name: 'Front Table', pricePaise: 320000, rowStart: 'A', rowEnd: 'B', sortOrder: 1 },
          { id: 'tier_mb1_lounge', key: 'lounge', name: 'Lounge', pricePaise: 180000, rowStart: 'C', rowEnd: 'D', sortOrder: 2 },
          { id: 'tier_mb1_deck', key: 'deck', name: 'Upper Deck', pricePaise: 90000, rowStart: 'E', rowEnd: 'F', sortOrder: 3 },
        ],
      },
    ],
  },
  {
    venue: {
      id: 'venue_salt_lake',
      name: 'Salt Lake Amphitheatre',
      city: 'Kolkata',
      address: 'Sector III, Bidhannagar, Kolkata 700098',
    },
    event: {
      id: 'evt_desi_frequency',
      slug: 'desi-frequency-night',
      title: 'Desi Frequency Night',
      artist: 'Karan Verma & The Bassline',
      genre: 'Hip-Hop',
      description: 'High-energy live hip-hop backed by a five-piece band, custom brass stabs, and guest freestyle cyphers.',
      posterUrl: '/posters/desi-frequency.svg',
      featured: false,
      status: 'PUBLISHED',
    },
    shows: [
      {
        id: 'show_desi_freq_1',
        label: 'Open-Air Headline',
        dayOffset: 36,
        hourUtc: 13,
        seatRows: 8,
        seatsPerRow: 20,
        status: 'ON_SALE',
        tiers: [
          { id: 'tier_df1_pit', key: 'pit', name: 'Golden Pit', pricePaise: 420000, rowStart: 'A', rowEnd: 'B', sortOrder: 1 },
          { id: 'tier_df1_fan', key: 'fan', name: 'Fan Zone', pricePaise: 220000, rowStart: 'C', rowEnd: 'E', sortOrder: 2 },
          { id: 'tier_df1_general', key: 'general', name: 'General', pricePaise: 80000, rowStart: 'F', rowEnd: 'H', sortOrder: 3 },
        ],
      },
    ],
  },
  {
    venue: {
      id: 'venue_kalakshetra',
      name: 'Kalakshetra Courtyard',
      city: 'Chennai',
      address: 'Thiruvanmiyur Beach Road, Chennai 600041',
    },
    event: {
      id: 'evt_starlight_acoustic',
      slug: 'starlight-acoustic-evening',
      title: 'Starlight Acoustic Evening',
      artist: 'Meera Krishnan',
      genre: 'Pop',
      description: 'Unplugged arrangements and story-driven songwriting under the open coastal sky with piano and acoustic guitar.',
      posterUrl: '/posters/starlight-acoustic.svg',
      featured: false,
      status: 'PUBLISHED',
    },
    shows: [
      {
        id: 'show_starlight_acoustic_1',
        label: 'Courtyard Concert',
        dayOffset: 42,
        hourUtc: 12,
        seatRows: 5,
        seatsPerRow: 12,
        status: 'ON_SALE',
        tiers: [
          { id: 'tier_sa1_royal', key: 'royal', name: 'Royal', pricePaise: 380000, rowStart: 'A', rowEnd: 'A', sortOrder: 1 },
          { id: 'tier_sa1_classic', key: 'classic', name: 'Classic', pricePaise: 210000, rowStart: 'B', rowEnd: 'C', sortOrder: 2 },
          { id: 'tier_sa1_garden', key: 'garden', name: 'Garden', pricePaise: 110000, rowStart: 'D', rowEnd: 'E', sortOrder: 3 },
        ],
      },
    ],
  },
];

function expandTierRows(tiers, seatRows) {
  const labels = [];
  const tierIds = [];
  const prices = [];
  for (let i = 0; i < seatRows; i += 1) {
    const label = String.fromCharCode(65 + i);
    const tier = tiers.find((t) => label >= t.rowStart && label <= t.rowEnd) || tiers[tiers.length - 1];
    labels.push(label);
    tierIds.push(tier.id);
    prices.push(tier.pricePaise);
  }
  return { labels, tierIds, prices };
}

async function seedSeatsForShow(client, showId, tiers, seatRows, seatsPerRow) {
  // Always resolve against the actual persisted tiers so re-running seed never references missing IDs
  // and never overwrites admin-edited seat prices, holds, blocks, or sales.
  const { rows: persistedTiers } = await client.query(`
    SELECT id, tier_key AS "key", name, price_paise AS "pricePaise",
           row_start AS "rowStart", row_end AS "rowEnd", sort_order AS "sortOrder"
    FROM pricing_tiers
    WHERE show_id = $1
    ORDER BY sort_order ASC, row_start ASC
  `, [showId]);
  const activeTiers = persistedTiers.length > 0 ? persistedTiers : tiers;
  const { labels, tierIds, prices } = expandTierRows(activeTiers, seatRows);
  const { rowCount } = await client.query(`
    INSERT INTO seats (show_id, id, row_label, number, price, tier_id)
    SELECT $1, label || n, label, n, price, tier_id
    FROM unnest($2::text[], $3::int[], $4::text[]) AS rows(label, price, tier_id)
    CROSS JOIN generate_series(1, $5::int) AS numbers(n)
    ORDER BY label, n
    ON CONFLICT (show_id, id) DO NOTHING
  `, [showId, labels, prices, tierIds, seatsPerRow]);
  return rowCount;
}

// Idempotently seeds venues, events, shows, pricing tiers, and missing seats.
// Never overwrites existing holds, bookings, statuses, or admin-edited prices.
async function seed(db) {
  const run = async (client) => {
    let insertedSeats = 0;
    let defaultShowSeats = 0;

    for (const entry of CATALOG) {
      const { venue, event, shows } = entry;
      await client.query(`
        INSERT INTO venues (id, name, city, address)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (id) DO NOTHING
      `, [venue.id, venue.name, venue.city, venue.address]);

      await client.query(`
        INSERT INTO events (id, slug, title, artist, genre, description, poster_url, featured, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (id) DO NOTHING
      `, [
        event.id,
        event.slug,
        event.title,
        event.artist,
        event.genre,
        event.description,
        event.posterUrl,
        event.featured,
        event.status,
      ]);

      for (const show of shows) {
        await client.query(`
          INSERT INTO shows (
            id, event_id, venue_id, label, starts_at, booking_opens_at, booking_closes_at,
            status, seat_rows, seats_per_row
          )
          VALUES (
            $1, $2, $3, $4,
            ((date_trunc('day', now() AT TIME ZONE 'UTC') + make_interval(days => $5::int, hours => $6::int)) AT TIME ZONE 'UTC'),
            now() - interval '30 days',
            ((date_trunc('day', now() AT TIME ZONE 'UTC') + make_interval(days => $5::int, hours => $6::int)) AT TIME ZONE 'UTC'),
            $7, $8, $9
          )
          ON CONFLICT (id) DO NOTHING
        `, [
          show.id,
          event.id,
          venue.id,
          show.label,
          show.dayOffset,
          show.hourUtc,
          show.status,
          show.seatRows,
          show.seatsPerRow,
        ]);

        // Only insert default tiers if this show has no tiers yet (never fight admin edits).
        const { rowCount: existingTiers } = await client.query(
          'SELECT 1 FROM pricing_tiers WHERE show_id = $1 LIMIT 1',
          [show.id]
        );
        if (existingTiers === 0) {
          for (const tier of show.tiers) {
            await client.query(`
              INSERT INTO pricing_tiers (id, show_id, tier_key, name, price_paise, row_start, row_end, sort_order)
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
              ON CONFLICT (id) DO NOTHING
            `, [tier.id, show.id, tier.key, tier.name, tier.pricePaise, tier.rowStart, tier.rowEnd, tier.sortOrder]);
          }
        }

        const count = await seedSeatsForShow(client, show.id, show.tiers, show.seatRows, show.seatsPerRow);
        insertedSeats += count;
        if (show.id === DEFAULT_SHOW_ID) defaultShowSeats = count;
      }
    }

    return { insertedSeats, defaultShowSeats };
  };

  if (db) {
    const result = await run(db);
    return result.insertedSeats;
  }
  const result = await transaction(run);
  return result.insertedSeats;
}

if (require.main === module) {
  seed()
    .then((count) => console.log(`Seeded ${count} new seat(s) across concert catalog`))
    .catch((err) => {
      console.error('Seed failed:', err.message);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}

module.exports = { seed, seedSeatsForShow, CATALOG };
