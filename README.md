# Encore — Concert Booking Platform

A full-stack multi-concert ticket booking platform built with React, Vite, JavaScript, Express, Node.js 22 LTS, and PostgreSQL (Neon). Guests can discover featured and upcoming concerts, filter by city, genre, and date, inspect venue/show schedules, and browse zoomable, show-specific interactive seat maps with live SSE updates. Authenticated customers can hold up to six seats per show (one active hold per customer per show), complete clearly labeled simulated checkout with decline/retry handling, and view printable/downloadable digital passes with unique booking references and ticket codes. Administrators manage concerts, venues, shows, pricing tiers, seat inventory, and bookings from a dedicated sidebar dashboard with real-data occupancy and simulated revenue charts.

## Quick Start

Use Node.js 22 LTS (`>=22.12 <23`), npm, and PostgreSQL.

1. Create local application and disposable test databases:

   ```sh
   createdb -h 127.0.0.1 -U postgres concert
   createdb -h 127.0.0.1 -U postgres concert_test
   ```

2. Copy [.env.example](.env.example) to `.env` in the repository root and set local `DATABASE_URL` and `TEST_DATABASE_URL` values. If your checkout is already linked to Neon, keep your environment files intact and pass shell overrides for local runs.

3. Install, migrate, seed, build, and start:

   ```sh
   npm ci --include=dev
   npm run db:migrate
   npm run db:seed
   npm run build
   npm start
   ```

Open [http://localhost:3000](http://localhost:3000). For local development with hot reload, run `npm run dev` (Express on port `3000`, Vite on port `5173` proxying `/api`).

## Seeded Catalog

`npm run db:seed` (and server startup) idempotently seeds **6 fictional concerts**, **6 venues**, **7 shows**, and **1,220 seats** with original `960×540` editorial SVG posters in `client/public/posters/`:

| Concert | Artist | Genre | Venue & City | Shows / Seats |
|---|---|---|---|---|
| Aurora Pulse: Live in Concert | The Neon Meridian | Electronic | Indira Dome Arena, Mumbai | 1 show (`show_default`), 500 seats (`10×50`) |
| Monsoon Ragas | Ananya Rao Collective | Classical Fusion | Chowdiah Symphony Hall, Bengaluru | 2 shows, 160 seats each (`8×20`) |
| Velvet Riot World Tour | Static Harbour | Indie Rock | Siri Fort Auditorium, New Delhi | 1 show, 96 seats (`6×16`) |
| Midnight Brass Sessions | The Deccan Quartet | Jazz | Shilpakala Atrium, Hyderabad | 1 show, 84 seats (`6×14`) |
| Desi Frequency Night | Karan Verma & The Bassline | Hip-Hop | Salt Lake Amphitheatre, Kolkata | 1 show, 160 seats (`8×20`) |
| Starlight Acoustic Evening | Meera Krishnan | Pop | Kalakshetra Courtyard, Chennai | 1 show, 60 seats (`5×12`) |

## Neon, Migrations & Security

- Existing migrations [001_booking.sql](server/migrations/001_booking.sql) and [002_accounts.sql](server/migrations/002_accounts.sql) are untouched.
- [003_multi_concert.sql](server/migrations/003_multi_concert.sql) adds `venues`, `events`, `shows`, and `pricing_tiers`, creates `show_default`, migrates all existing Phase 1/2 inventory, holds, and bookings into `show_default`, scopes seat primary keys to `(show_id, id)` and booking uniqueness to `(show_id, seat_id)`, adds `BLOCKED` seat status, and backfills unique `booking_reference` and `ticket_code` identifiers.
- Startup verifies `sessions`, `events`, `venues`, `shows`, `pricing_tiers`, `holds.show_id`, `holds.booking_reference`, `bookings.ticket_code`, and `seats.tier_id` exist and prints actionable error guidance without exposing credentials.
- **Passwords:** Signup enforces **6–128 characters** (Argon2id hashing). For public deployments without MFA, consider raising the minimum to 12–15+ characters.
- **Date filtering:** `GET /api/concerts?date=YYYY-MM-DD` validates actual UTC calendar dates (rejecting `2027-02-30`, `2027-02-29`, `1900-02-29`, `2027-13-01`, etc. with HTTP `400`).
- **Pricing integrity:** Admin tier price updates lock all seats in the tier, reject updates if any live hold exists (`409 ACTIVE_HOLDS_EXIST`), update all eligible unsold seats including expired (unswept) holds, sync tier prices on hold creation and seat release/sweep, and preserve paid `bookings.price` history untouched.

## Admin Setup

Public signup always creates a `customer`. Promote a verified account UUID using:

```sql
SELECT id, full_name, email, role FROM users WHERE NOT archived;
```

```sh
npm run admin:promote -- <verified-account-uuid>
```

Promotion revokes existing sessions for that account. Sign in again to access `/admin` and `/api/admin/*`.

## Testing

All test scripts require `TEST_DATABASE_URL` pointing to a separate loopback PostgreSQL database ending in `_test`. Each run creates an isolated random schema, migrates, seeds, tests, and drops only that schema. **Never point tests at Neon.**

```sh
npm test
```

| Script | Coverage |
|---|---|
| `npm run test:concurrency` | 26 PostgreSQL integration tests (original 19 adapted incl. `SAVEPOINT`-safe migration test + 7 multi-concert/RBAC/SSE/date/stale-pricing regression tests) |
| `npm run test:production` | Required `SESSION_SECRET`, Secure host-only cookies, `no-store`, admin gating, disabled reset, auth IP rate limits |
| `npm run build` | Production Vite build |
| `npm run test:browser` | Playwright end-to-end customer & admin flows across desktop (`1366px`) and mobile (`360px`) viewports (discovery, city filter, guest seat preservation through login, simultaneous holds, SSE, mock payment failure + retry, My Tickets, RBAC denial, cross-tab logout, admin overview/bookings/venues) |

## Design System & Superseded Assets

The Encore UI uses a unified dark charcoal token system across [tokens.css](client/src/tokens.css), [components.css](client/src/components.css), [pages.css](client/src/pages.css), and [ui.jsx](client/src/components/ui.jsx). Digital tickets display authentic unique `TKT-...` ticket codes on perforated stubs rather than decorative fake QR patterns.

After the redesign, the old Phase 2/3 stylesheets (`client/src/styles.css`, `client/src/account.css`, `client/src/phase3.css`) are no longer imported anywhere and can be safely deleted.

## Limitations

- Payments are simulated locally; no real payment gateway or card collection is implemented.
- Seat caches, SSE streams, rate limits, latency metrics, and expiry cleanup run in a single Express process (no Redis or microservices).
- Changes are not deployed or pushed automatically.
