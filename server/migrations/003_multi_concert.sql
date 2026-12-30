-- Phase 3: Multi-concert events, venues, shows, pricing tiers, show-scoped seats/holds/bookings.
-- Preserves all Phase 1 & Phase 2 historical records by migrating them into show_default.

CREATE TABLE venues (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 150),
  city TEXT NOT NULL CHECK (length(btrim(city)) BETWEEN 1 AND 100),
  address TEXT NOT NULL CHECK (length(btrim(address)) BETWEEN 1 AND 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (name, city)
);

CREATE TABLE events (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' AND length(slug) BETWEEN 1 AND 120),
  title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  artist TEXT NOT NULL CHECK (length(btrim(artist)) BETWEEN 1 AND 160),
  genre TEXT NOT NULL CHECK (length(btrim(genre)) BETWEEN 1 AND 80),
  description TEXT NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 4000),
  poster_url TEXT NOT NULL CHECK (
    length(btrim(poster_url)) BETWEEN 1 AND 500
    AND (poster_url LIKE '/%' OR poster_url LIKE 'https://%')
  ),
  featured BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'CANCELLED', 'ARCHIVED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_events_status ON events(status);
CREATE INDEX idx_events_genre ON events(genre);
CREATE INDEX idx_events_featured ON events(featured) WHERE status = 'PUBLISHED';

CREATE TABLE shows (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  event_id TEXT NOT NULL REFERENCES events(id),
  venue_id TEXT NOT NULL REFERENCES venues(id),
  label TEXT CHECK (label IS NULL OR length(btrim(label)) BETWEEN 1 AND 120),
  starts_at TIMESTAMPTZ NOT NULL,
  booking_opens_at TIMESTAMPTZ NOT NULL,
  booking_closes_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED', 'ON_SALE', 'SOLD_OUT', 'CANCELLED', 'ARCHIVED')),
  seat_rows INTEGER NOT NULL CHECK (seat_rows BETWEEN 1 AND 26),
  seats_per_row INTEGER NOT NULL CHECK (seats_per_row BETWEEN 1 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (booking_closes_at > booking_opens_at),
  CHECK (booking_closes_at <= starts_at + interval '6 hours'),
  UNIQUE (id, event_id)
);

CREATE INDEX idx_shows_event_id ON shows(event_id);
CREATE INDEX idx_shows_venue_id ON shows(venue_id);
CREATE INDEX idx_shows_starts_at ON shows(starts_at);
CREATE INDEX idx_shows_status_starts ON shows(status, starts_at);
CREATE UNIQUE INDEX idx_shows_venue_start_active
  ON shows(venue_id, starts_at)
  WHERE status NOT IN ('CANCELLED', 'ARCHIVED');

CREATE TABLE pricing_tiers (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  show_id TEXT NOT NULL REFERENCES shows(id),
  tier_key TEXT NOT NULL CHECK (tier_key ~ '^[a-z0-9_-]{1,40}$'),
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  price_paise INTEGER NOT NULL CHECK (price_paise > 0),
  row_start TEXT NOT NULL CHECK (row_start ~ '^[A-Z]$'),
  row_end TEXT NOT NULL CHECK (row_end ~ '^[A-Z]$' AND row_end >= row_start),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (show_id, tier_key),
  UNIQUE (id, show_id)
);

CREATE INDEX idx_pricing_tiers_show_id ON pricing_tiers(show_id);

-- Create the default venue, event, show, and pricing tiers that receive all
-- pre-existing Phase 1/2 seats, holds, and bookings without losing history.
DO $$
DECLARE
  v_max_row INTEGER;
  v_max_num INTEGER;
  v_default_rows INTEGER;
  v_default_per_row INTEGER;
  v_starts_at TIMESTAMPTZ := (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '14 days 14 hours') AT TIME ZONE 'UTC';
BEGIN
  SELECT COALESCE(MAX(ascii(upper(left(row_label, 1))) - 64), 10),
         COALESCE(MAX(number), 50)
    INTO v_max_row, v_max_num
    FROM seats;

  v_default_rows := LEAST(26, GREATEST(10, v_max_row));
  v_default_per_row := LEAST(100, GREATEST(50, v_max_num));

  INSERT INTO venues (id, name, city, address)
  VALUES (
    'venue_indira_dome',
    'Indira Dome Arena',
    'Mumbai',
    'Plot 14, Worli Seaface Promenade, Mumbai 400018'
  )
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO events (id, slug, title, artist, genre, description, poster_url, featured, status)
  VALUES (
    'evt_aurora_pulse',
    'aurora-pulse-live',
    'Aurora Pulse: Live in Concert',
    'The Neon Meridian',
    'Electronic',
    'An expansive audiovisual arena show blending analog synths, live percussion, and full-dome projection design.',
    '/posters/aurora-pulse.svg',
    true,
    'PUBLISHED'
  )
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO shows (
    id, event_id, venue_id, label, starts_at, booking_opens_at, booking_closes_at,
    status, seat_rows, seats_per_row
  )
  VALUES (
    'show_default',
    'evt_aurora_pulse',
    'venue_indira_dome',
    'Opening Night — Main Arena',
    v_starts_at,
    now() - interval '30 days',
    v_starts_at,
    'ON_SALE',
    v_default_rows,
    v_default_per_row
  )
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO pricing_tiers (id, show_id, tier_key, name, price_paise, row_start, row_end, sort_order)
  VALUES
    ('tier_default_premium', 'show_default', 'premium', 'Premium', 500000, 'A', 'B', 1),
    ('tier_default_standard', 'show_default', 'standard', 'Standard', 300000, 'C', 'E', 2),
    ('tier_default_economy', 'show_default', 'economy', 'Economy', 150000, 'F', chr(64 + v_default_rows), 3)
  ON CONFLICT (id) DO NOTHING;
END $$;

-- Drop old constraints that assumed a single global seat catalog before altering keys.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'bookings'::regclass
      AND (
        contype = 'u'
        OR (contype = 'f' AND confrelid IN ('seats'::regclass, 'hold_seats'::regclass, 'holds'::regclass))
      )
  LOOP
    EXECUTE format('ALTER TABLE bookings DROP CONSTRAINT %I', r.conname);
  END LOOP;

  FOR r IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'hold_seats'::regclass
      AND contype IN ('p', 'u', 'f')
  LOOP
    EXECUTE format('ALTER TABLE hold_seats DROP CONSTRAINT %I', r.conname);
  END LOOP;

  FOR r IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'seats'::regclass
      AND (
        contype IN ('p', 'u', 'f')
        OR (contype = 'c' AND pg_get_constraintdef(oid) LIKE '%AVAILABLE%')
      )
  LOOP
    EXECUTE format('ALTER TABLE seats DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

-- Migrate holds to reference their show and carry unique booking references when paid.
ALTER TABLE holds ADD COLUMN show_id TEXT;
ALTER TABLE holds ADD COLUMN booking_reference TEXT;

UPDATE holds SET show_id = 'show_default' WHERE show_id IS NULL;

WITH ranked_paid AS (
  SELECT id, row_number() OVER (ORDER BY created_at, id) AS rn
  FROM holds
  WHERE status = 'PAID' AND booking_reference IS NULL
)
UPDATE holds h
SET booking_reference = 'CB-LEGACY-' || lpad(r.rn::text, 4, '0') || '-' || upper(substr(md5(h.id), 1, 6))
FROM ranked_paid r
WHERE h.id = r.id;

ALTER TABLE holds ALTER COLUMN show_id SET NOT NULL;
ALTER TABLE holds ADD CONSTRAINT holds_show_id_fkey FOREIGN KEY (show_id) REFERENCES shows(id);
ALTER TABLE holds ADD CONSTRAINT holds_id_show_id_key UNIQUE (id, show_id);
ALTER TABLE holds ADD CONSTRAINT holds_booking_reference_key UNIQUE (booking_reference);
ALTER TABLE holds ADD CONSTRAINT holds_paid_reference_check CHECK (status <> 'PAID' OR booking_reference IS NOT NULL);

DROP INDEX IF EXISTS idx_active_holds_by_owner;
CREATE INDEX idx_active_holds_by_owner_show ON holds(user_id, show_id, expires_at) WHERE status = 'ACTIVE';
CREATE INDEX idx_holds_show_status_expires ON holds(show_id, status, expires_at);

-- Migrate seats to composite primary key (show_id, id) with tier ownership and BLOCKED support.
ALTER TABLE seats ADD COLUMN show_id TEXT;
ALTER TABLE seats ADD COLUMN tier_id TEXT;

UPDATE seats SET show_id = 'show_default' WHERE show_id IS NULL;

UPDATE seats s
SET tier_id = COALESCE(
  (
    SELECT pt.id
    FROM pricing_tiers pt
    WHERE pt.show_id = s.show_id
      AND upper(left(s.row_label, 1)) BETWEEN pt.row_start AND pt.row_end
    ORDER BY pt.sort_order ASC
    LIMIT 1
  ),
  'tier_default_economy'
)
WHERE s.tier_id IS NULL;

ALTER TABLE seats ALTER COLUMN show_id SET NOT NULL;
ALTER TABLE seats ALTER COLUMN tier_id SET NOT NULL;
ALTER TABLE seats ADD CONSTRAINT seats_pkey PRIMARY KEY (show_id, id);
ALTER TABLE seats ADD CONSTRAINT seats_show_row_number_key UNIQUE (show_id, row_label, number);
ALTER TABLE seats ADD CONSTRAINT seats_show_id_fkey FOREIGN KEY (show_id) REFERENCES shows(id);
ALTER TABLE seats ADD CONSTRAINT seats_tier_show_fkey FOREIGN KEY (tier_id, show_id) REFERENCES pricing_tiers(id, show_id);
ALTER TABLE seats ADD CONSTRAINT seats_hold_show_fkey FOREIGN KEY (hold_id, show_id) REFERENCES holds(id, show_id);
ALTER TABLE seats ADD CONSTRAINT seats_status_check CHECK (status IN ('AVAILABLE', 'HELD', 'SOLD', 'BLOCKED'));
ALTER TABLE seats ADD CONSTRAINT seats_hold_null_check CHECK ((status IN ('AVAILABLE', 'BLOCKED')) = (hold_id IS NULL));

DROP INDEX IF EXISTS idx_seats_status;
DROP INDEX IF EXISTS idx_seats_hold_id;
CREATE INDEX idx_seats_show_status ON seats(show_id, status);
CREATE INDEX idx_seats_show_hold_id ON seats(show_id, hold_id);

-- Migrate hold_seats to carry show_id and enforce matching show across hold and seat.
ALTER TABLE hold_seats ADD COLUMN show_id TEXT;
UPDATE hold_seats hs
SET show_id = h.show_id
FROM holds h
WHERE h.id = hs.hold_id AND hs.show_id IS NULL;

ALTER TABLE hold_seats ALTER COLUMN show_id SET NOT NULL;
ALTER TABLE hold_seats ADD CONSTRAINT hold_seats_pkey PRIMARY KEY (hold_id, seat_id);
ALTER TABLE hold_seats ADD CONSTRAINT hold_seats_hold_show_seat_key UNIQUE (hold_id, show_id, seat_id);
ALTER TABLE hold_seats ADD CONSTRAINT hold_seats_hold_show_fkey FOREIGN KEY (hold_id, show_id) REFERENCES holds(id, show_id);
ALTER TABLE hold_seats ADD CONSTRAINT hold_seats_show_seat_fkey FOREIGN KEY (show_id, seat_id) REFERENCES seats(show_id, id);
CREATE INDEX idx_hold_seats_show_seat ON hold_seats(show_id, seat_id);

-- Migrate bookings to scope uniqueness to (show_id, seat_id) and assign unique ticket codes.
ALTER TABLE bookings ADD COLUMN show_id TEXT;
ALTER TABLE bookings ADD COLUMN ticket_code TEXT;

UPDATE bookings b
SET show_id = h.show_id
FROM holds h
WHERE h.id = b.hold_id AND b.show_id IS NULL;

WITH ranked_bookings AS (
  SELECT id, row_number() OVER (ORDER BY created_at, id) AS rn
  FROM bookings
  WHERE ticket_code IS NULL
)
UPDATE bookings b
SET ticket_code = 'TKT-LEGACY-' || lpad(r.rn::text, 5, '0') || '-' || upper(substr(md5(b.id), 1, 6))
FROM ranked_bookings r
WHERE b.id = r.id;

ALTER TABLE bookings ALTER COLUMN show_id SET NOT NULL;
ALTER TABLE bookings ALTER COLUMN ticket_code SET NOT NULL;
ALTER TABLE bookings ADD CONSTRAINT bookings_ticket_code_key UNIQUE (ticket_code);
ALTER TABLE bookings ADD CONSTRAINT bookings_show_seat_key UNIQUE (show_id, seat_id);
ALTER TABLE bookings ADD CONSTRAINT bookings_show_id_fkey FOREIGN KEY (show_id) REFERENCES shows(id);
ALTER TABLE bookings ADD CONSTRAINT bookings_hold_show_fkey FOREIGN KEY (hold_id, show_id) REFERENCES holds(id, show_id);
ALTER TABLE bookings ADD CONSTRAINT bookings_show_seat_fkey FOREIGN KEY (show_id, seat_id) REFERENCES seats(show_id, id);
ALTER TABLE bookings ADD CONSTRAINT bookings_hold_show_seat_fkey
  FOREIGN KEY (hold_id, show_id, seat_id) REFERENCES hold_seats(hold_id, show_id, seat_id);

CREATE INDEX idx_bookings_show_created ON bookings(show_id, created_at DESC);
