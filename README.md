# Concert Booking Platform (Phase 3)

A multi-concert ticket booking platform built with React, Vite, Express, Node.js 22 LTS, and PostgreSQL (Neon). Guests can discover upcoming and featured concerts, search and filter by city, genre, and date, inspect venue/show schedules, and browse show-specific interactive seat maps. Authenticated customers can hold up to six seats per show (one active hold per customer per show), complete simulated checkout with decline/retry handling, and view printable/downloadable digital tickets with unique booking references and ticket IDs. Administrators manage concerts, venues, shows, pricing tiers, seat inventory, and bookings from a dedicated role-gated dashboard.

The application runs as one Express process serving a same-origin React UI in JavaScript throughout. [neon.ts](neon.ts) configures PostgreSQL for the Neon CLI. Authentication runs directly in Express using Argon2id, database-backed sessions, and CSRF protection.

## Quick start

Use Node.js 22 LTS (22.12 or newer in the 22.x line), npm, and PostgreSQL. Select [.node-version](.node-version) if using a version manager.

1. Create application and test databases on a local PostgreSQL server:

   ```sh
   createdb -h 127.0.0.1 -U postgres concert
   createdb -h 127.0.0.1 -U postgres concert_test
   ```

2. For a new local setup, copy [.env.example](.env.example) to `.env` in the repository root and set local `DATABASE_URL` and `TEST_DATABASE_URL` values. If your checkout is already linked to Neon, preserve `.env` and use shell overrides for local runs.

3. Install dependencies, migrate, seed, build, and start:

   ```sh
   npm ci --include=dev
   npm run db:migrate
   npm run db:seed
   npm run build
   npm start
   ```

Open [http://localhost:3000](http://localhost:3000). Browse concerts, open a concert to select a show and seats, sign up or log in to hold seats, pay through the clearly labeled simulated checkout, and visit **My Tickets**.

For hot reload, run `npm run dev` (Express on port 3000, Vite on port 5173 proxying `/api`).

## Seeded Catalog

`npm run db:seed` (and server startup) idempotently seeds **6 fictional concerts**, **6 venues**, **7 shows**, and **1,220 seats** with original local SVG posters under `client/public/posters/`:

| Concert | Artist | Genre | Venue & City | Shows / Seats |
|---|---|---|---|---|
| Aurora Pulse: Live in Concert | The Neon Meridian | Electronic | Indira Dome Arena, Mumbai | 1 show (`show_default`), 500 seats (`10×50`) |
| Monsoon Ragas | Ananya Rao Collective | Classical Fusion | Chowdiah Symphony Hall, Bengaluru | 2 shows, 160 seats each (`8×20`) |
| Velvet Riot World Tour | Static Harbour | Indie Rock | Siri Fort Auditorium, New Delhi | 1 show, 96 seats (`6×16`) |
| Midnight Brass Sessions | The Deccan Quartet | Jazz | Shilpakala Atrium, Hyderabad | 1 show, 84 seats (`6×14`) |
| Desi Frequency Night | Karan Verma & The Bassline | Hip-Hop | Salt Lake Amphitheatre, Kolkata | 1 show, 160 seats (`8×20`) |
| Starlight Acoustic Evening | Meera Krishnan | Pop | Kalakshetra Courtyard, Chennai | 1 show, 60 seats (`5×12`) |

Re-running `npm run db:seed` uses `ON CONFLICT ... DO NOTHING` and checks for existing show pricing tiers before inserting defaults, so it never clears bookings, holds, blocks, or admin-edited prices.

## Neon and Migrations

The server reads root `.env` if present, otherwise `.env.local`. Shell variables take precedence.

- `npm run db:migrate` applies pending numbered SQL files in a single transaction guarded by an advisory lock and records applied versions in `schema_migrations`.
- Existing migrations `001_booking.sql` and `002_accounts.sql` are untouched.
- [003_multi_concert.sql](server/migrations/003_multi_concert.sql) introduces `venues`, `events`, `shows`, and `pricing_tiers`, creates the default event/venue/show (`show_default`), migrates all pre-existing Phase 1 & Phase 2 seats, holds, and bookings into `show_default`, converts `seats` to composite primary key `(show_id, id)` and `bookings` uniqueness to `UNIQUE (show_id, seat_id)`, adds `BLOCKED` seat support, and backfills unique `booking_reference` and `ticket_code` values on historical paid holds and bookings.
- Before applying `003_multi_concert.sql` to a live database, stop older writers so incompatible single-show inserts cannot race the migration.
- Runtime queries use `DATABASE_URL`; CLI migrations prefer `DATABASE_URL_UNPOOLED`.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | Required | PostgreSQL connection URL for runtime queries |
| `DATABASE_URL_UNPOOLED` | Same as `DATABASE_URL` | Direct PostgreSQL connection for CLI migrations |
| `NEON_DNS_SERVERS` | System resolver | Optional comma-separated DNS resolver IPs for `*.neon.tech` |
| `TEST_DATABASE_URL` | Required for tests | Separate local loopback database ending in `_test` |
| `DATABASE_SSL_CA` | Node trust store | Optional PEM CA bundle path |
| `PORT` | 3000 | Express listening port |
| `HOLD_TTL_SECONDS` | 300 (`.env.example`: 120) | Temporary seat hold lifetime in seconds |
| `MAX_SEATS_PER_HOLD` | 6 | Max seats per hold request |
| `SEAT_ROWS`, `SEATS_PER_ROW` | 10, 50 | Seeded layout for `show_default` |
| `SWEEP_INTERVAL_SECONDS` | 5 | Background expiry cleanup interval |
| `RATE_LIMIT_WINDOW_SECONDS` | 10 | Rate limiter window |
| `RATE_LIMIT_READ_MAX`, `RATE_LIMIT_WRITE_MAX` | 120, 20 | Read/write requests per IP and per account per window |
| `NODE_ENV` | Development if unset | Set to `production` behind HTTPS |
| `SESSION_SECRET` | Random in dev | Required 32+ byte random secret in production |
| `SESSION_TTL_SECONDS` | 604800 | Fixed session lifetime (7 days) |
| `AUTH_RATE_LIMIT_MAX` | 12 | Combined signup/login attempts per IP per minute |
| `TRUST_PROXY_HOPS` | 0 | Trusted reverse proxy hop count |

Generate a production secret with:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

## Admin Setup

Public signup always creates a `customer`. To promote a verified user account:

```sql
SELECT id, full_name, email, role FROM users WHERE NOT archived;
```

```sh
npm run admin:promote -- <verified-account-uuid>
```

Promotion revokes all existing sessions for that account. Log in again to access `/admin` and `/api/admin/*`. Every admin endpoint validates the session and `role === 'admin'` on the server (and `X-CSRF-Token` on all mutations).

## Key Routes

### Frontend routes
- `/` — Concert discovery homepage (featured/upcoming, search, city/genre/date filters)
- `/concerts/:slug` (optional `?show=<showId>`) — Concert detail, show picker, live show-scoped seat map, checkout
- `/tickets` — Authenticated **My Tickets** with digital tickets, print, and HTML download
- `/admin` — Authenticated admin-only dashboard (Overview, Concerts, Venues, Shows & Inventory, Bookings)
- `/login`, `/signup` — Auth views preserving guest concert return path and selected seats

### API highlights
- Discovery: `GET /api/concerts`, `GET /api/concerts/:idOrSlug`, `GET /api/venues`, `GET /api/shows/:showId`
- Show-scoped seats & SSE: `GET /api/shows/:showId/seats`, `GET /api/shows/:showId/seats/suggest`, `GET /api/shows/:showId/events`
- Backwards-compatible aliases (`show_default`): `GET /api/seats`, `GET /api/seats/suggest`, `GET /api/events`
- Booking mutations (`Idempotency-Key` + `X-CSRF-Token`): `POST /api/shows/:showId/holds`, `POST /api/holds`, `POST /api/holds/:id/pay`, `DELETE /api/holds/:id`
- Tickets: `GET /api/bookings/mine`, `GET /api/bookings/mine/:holdId`
- Observability: `GET /api/health`, `GET /api/stats` (optional `?showId=`), `GET /api/metrics` (admin)
- Admin (`/api/admin/*`, admin + CSRF on writes): overview, concerts CRUD/publish/cancel/archive, venues CRUD, shows create/edit, pricing tier updates, seat block/unblock/tier reassignment, show inventory, and searchable/filterable/paginated bookings.

See [ARCHITECTURE.md](ARCHITECTURE.md) for full request/response contracts, error codes, locking order, and database details.

## Testing

All test runners require a disposable local loopback PostgreSQL database ending in `_test` via `TEST_DATABASE_URL`. They isolate runs in a random schema, migrate, seed, test, and drop only that schema. **Never point tests at Neon.**

```sh
npm test
```

Individual commands:

| Command | Coverage |
|---|---|
| `npm run test:concurrency` | 19 adapted Phase 1/2 tests + 6 new Phase 3 integration tests (25 total) |
| `npm run test:production` | Production `SESSION_SECRET`, Secure host-only cookie, `no-store`, admin gating, disabled reset, auth rate limiting |
| `npm run build` | Production Vite build |
| `npm run test:browser` | Playwright end-to-end customer & admin flows (discovery, filters, guest selection across login, simultaneous holds, SSE, mock payment fail/retry, My Tickets, RBAC, cross-tab logout, admin dashboard) |

## Limitations & Next Steps (Phase 4)

- Payments remain **simulated** locally; no real payment gateway or card collection is implemented.
- Seat caches, SSE streams, rate limits, metrics, and the expiry sweeper are process-local (single Express instance). Horizontal scaling requires Redis/pub-sub coordination.
- UI uses functional styling extending Phase 2; the full visual redesign is reserved for Phase 4.
- Original SVG posters live locally in `client/public/posters/`; no external CDN assets are required.
