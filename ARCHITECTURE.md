# Encore — Architecture

## a) Overview

One Express process serves the React/Vite SPA (`Encore`) and JSON/SSE API on the same origin. Guests browse published concerts, filter by city/genre/validated calendar date, inspect show schedules, subscribe to show-scoped SSE updates, and explore zoomable seat maps. Authenticated customers (Argon2id passwords with 6–128 char minimum, SHA-256-hashed database sessions, HMAC-SHA256 CSRF tokens) can hold up to `MAX_SEATS_PER_HOLD` seats per show with at most **one active hold per customer per show**. Paid orders generate a unique `booking_reference` and per-seat `ticket_code`.

## b) Database Schema & Pricing Integrity

Migrations `001_booking.sql` → `002_accounts.sql` → `003_multi_concert.sql` run sequentially inside an advisory-locked transaction:

- `users`, `sessions`, `idempotency_keys` (auth & replay protection)
- `venues` (`UNIQUE (name, city)`), `events` (unique `slug`, checked `poster_url`, `status`: `DRAFT | PUBLISHED | CANCELLED | ARCHIVED`), `shows` (UTC `TIMESTAMPTZ` booking window, `seat_rows` 1..26, `seats_per_row` 1..100, partial unique `(venue_id, starts_at)` for active shows), `pricing_tiers` (`price_paise` positive integer, `UNIQUE (id, show_id)`)
- `holds` (`show_id` FK, unique `booking_reference` when `PAID`, `UNIQUE (id, show_id)`)
- `seats` (composite PK `(show_id, id)`, `tier_id` composite FK, `status`: `AVAILABLE | HELD | SOLD | BLOCKED`, `hold_id` composite FK)
- `hold_seats` (`PRIMARY KEY (hold_id, seat_id)`, `UNIQUE (hold_id, show_id, seat_id)`)
- `bookings` (`UNIQUE (show_id, seat_id)`, unique `ticket_code`, purchase-time `price` snapshot in integer paise)

### Pricing & Hold Concurrency Guarantees
- **`updatePricingTier` (`server/services/admin.js`):** locks `shows` `FOR UPDATE` → `pricing_tiers` `FOR UPDATE` → all `seats` in the tier `ORDER BY row_label, number FOR UPDATE`. Samples `clock_timestamp()` after lock acquisition. Rejects with `409 ACTIVE_HOLDS_EXIST` if any seat has a live hold (`hold_expires_at > now`). Otherwise updates `pricing_tiers.price_paise` and updates `seats.price` for **all eligible unsold seats including expired (unswept) `HELD` seats**. `SOLD` seats and `bookings.price` are never modified.
- **`createHoldInTx` (`server/services/holds.js`):** locks advisory `(userId, showId)` → `users` `FOR KEY SHARE` → `shows` `FOR SHARE` → `seats` joined to `pricing_tiers` (`FOR UPDATE OF s`). Always computes totals and writes `seats.price` from `pricing_tiers.price_paise`, making stale seat pricing impossible.
- **`freeHeldSeats` (`server/services/holds.js`):** used by manual release, late-payment expiry, and the sweeper; resyncs returned seats to `pricing_tiers.price_paise` atomically.
- **`listSeatsSQL` (`server/services/seats.js`):** projects `pricing_tiers.price_paise` for every `AVAILABLE` seat (including expired unswept holds).

## c) Validation & Startup Hardening

- **Calendar dates:** `parseValidCalendarDate` in `server/services/concerts.js` validates real UTC calendar dates (including leap-year rules) before querying PostgreSQL, returning `400 VALIDATION_ERROR` instead of allowing `22008` `500` errors.
- **Passwords:** `server/services/auth.js` and `client/src/components/AuthPage.jsx` enforce 6–128 characters on signup (12–15+ characters is recommended if deployed publicly without MFA).
- **Startup checks:** `verifySchema()` checks core Phase 2 and Phase 3 tables/columns before listening, and `formatStartupError()` maps missing migrations (`42P01`/`42703`), auth errors (`28P01`), and unreachable hosts to clear messages without printing credentials.

## d) Show-Scoped SSE & Caching

- `server/services/events.js` maintains `globalVersion` + per-show `showVersions` and `globalClients` + per-show `showClients`. Mutations notify only the affected show's subscribers and global listeners.
- `server/services/seats.js` caches each show independently, bounding reuse by earliest active hold expiry, `booking_opens_at`, and `booking_closes_at`, with `Vary: Cookie` and `Cache-Control: private, no-store` per-user projections and ETags.

## e) API Surface

- **Auth:** `GET /api/auth/me`, `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`
- **Discovery:** `GET /api/concerts`, `GET /api/concerts/:idOrSlug`, `GET /api/venues`, `GET /api/shows/:showId`
- **Seats & SSE:** `GET /api/shows/:showId/seats`, `GET /api/shows/:showId/seats/suggest`, `GET /api/shows/:showId/events` (plus backwards-compatible `/api/seats`, `/api/seats/suggest`, `/api/events`)
- **Booking (`X-CSRF-Token` + `Idempotency-Key`):** `POST /api/shows/:showId/holds`, `POST /api/holds`, `POST /api/holds/:id/pay`, `DELETE /api/holds/:id`
- **Tickets & Observability:** `GET /api/bookings/mine`, `GET /api/bookings/mine/:holdId`, `GET /api/health`, `GET /api/stats` (optional `?showId=`), `GET /api/metrics` (admin)
- **Admin (`/api/admin/*`, `requireUser` + `requireAdmin` + `requireCsrf` on writes):** `overview`, `concerts` CRUD/status, `venues` CRUD, `shows` CRUD/status, `shows/:id/tiers/:tierId`, `shows/:id/seats/update`, `shows/:showId/inventory`, `bookings` (search/filter/paginate)

## f) Frontend Design System

- **Tokens:** `client/src/tokens.css` (deep charcoal `#0c0c0e`/`#141417`, warm off-white `#f5f2eb`, single accent `#e86a33`, `Fraunces` display + `Inter` UI + system fallbacks, `prefers-reduced-motion`, `@media print`)
- **Shared primitives:** `client/src/components.css` & `client/src/components/ui.jsx` (`BrandMark`, `Badge`, `SkeletonGrid`, `EmptyState`, `ConfirmModal`, `Footer`)
- **Pages:** `client/src/pages.css` (discovery hero/filters/grid, event banner, booking stepper, zoomable/scrollable seat map with zoom controls `75%–130%`, sticky checkout summary, booking confirmation, perforated digital pass stubs with `TKT-...` codes, sidebar admin console with real-data occupancy and simulated revenue charts)
- **Security:** `downloadTicketHtml` escapes all dynamic strings with `escapeHtml()`; no fake QR patterns are rendered; no card fields exist anywhere; admin UI only reflects backend RBAC enforcement.
