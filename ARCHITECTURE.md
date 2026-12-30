# Concert Booking Platform — Architecture (Phase 3)

## a) Overview

One Express process serves the React/Vite SPA and JSON/SSE API on the same origin. Guests can discover published concerts, filter by city/genre/date, inspect show schedules, subscribe to show-scoped SSE updates, and browse interactive seat maps. Authenticated customers (PostgreSQL sessions with Argon2id passwords and HMAC CSRF tokens) can hold up to `MAX_SEATS_PER_HOLD` seats per show, with at most **one active hold per customer per show** (customers may simultaneously hold seats in different shows). Confirmed payments generate a unique `booking_reference` per order and a unique `ticket_code` per seat.

### Trust boundaries and security
- **Authentication:** `GET /api/auth/me` issues a guest cookie (`g.`) or validates a live session (`s.`) stored as a SHA-256 digest in `sessions`. Only the server session sets `req.user` / `req.userId`. Forged headers (`X-User-Id`, etc.) are ignored.
- **CSRF:** Every state-changing route verifies `X-CSRF-Token` against an HMAC-SHA256 of the cookie using `SESSION_SECRET` with `crypto.timingSafeEqual`, and rejects `Sec-Fetch-Site: cross-site`.
- **RBAC:** Every `/api/admin/*` route enforces `requireUser` + `requireAdmin` at the router level, and every mutation enforces `requireCsrf`. Frontend role checks only control visibility.
- **Safe URLs & escaping:** Event `poster_url` only allows relative `/path` (not `//`) or `https://`. Downloadable HTML tickets escape all dynamic values.
- **No secrets exposed:** Admin booking APIs and customer APIs never select or return `password_hash`, `token_hash`, or session tokens.

## b) Database Schema (Migrations 001 → 002 → 003)

Existing migrations `001_booking.sql` and `002_accounts.sql` are preserved untouched. `003_multi_concert.sql` extends the schema inside a single transaction and migrates all pre-existing Phase 1/2 seats, holds, and bookings into `show_default` (*Aurora Pulse: Live in Concert* at *Indira Dome Arena, Mumbai*).

| Table | Key Columns & Constraints |
|---|---|
| `users` | UUID `id`, `full_name`, unique lowercased `email`, Argon2id `password_hash`, `role` (`customer` \| `admin`), `archived`, UTC `TIMESTAMPTZ` |
| `sessions` | `token_hash` (32-byte SHA-256 PK), `user_id` FK, UTC `created_at` / `expires_at` |
| `venues` | `id`, `name`, `city`, `address`, `UNIQUE (name, city)`, UTC `TIMESTAMPTZ` |
| `events` | `id`, unique `slug`, `title`, `artist`, `genre`, `description`, checked `poster_url`, `featured`, `status` (`DRAFT` \| `PUBLISHED` \| `CANCELLED` \| `ARCHIVED`), UTC `TIMESTAMPTZ` |
| `shows` | `id`, `event_id` FK, `venue_id` FK, `label`, `starts_at`, `booking_opens_at`, `booking_closes_at` (`TIMESTAMPTZ` UTC), `status` (`SCHEDULED` \| `ON_SALE` \| `SOLD_OUT` \| `CANCELLED` \| `ARCHIVED`), `seat_rows` (1..26), `seats_per_row` (1..100), `UNIQUE (id, event_id)`, partial unique `(venue_id, starts_at)` for active shows |
| `pricing_tiers` | `id`, `show_id` FK, `tier_key`, `name`, `price_paise` (positive integer), `row_start`..`row_end`, `sort_order`, `UNIQUE (show_id, tier_key)`, `UNIQUE (id, show_id)` |
| `holds` | `id`, `show_id` FK, `user_id` FK, `status` (`ACTIVE` \| `PAID` \| `EXPIRED` \| `RELEASED`), `expires_at` / `created_at` (UTC epoch ms), `total` (integer paise), unique `booking_reference` (required when `PAID`), `UNIQUE (id, show_id)` |
| `seats` | Composite PK `(show_id, id)`, `row_label`, `number`, `price` (integer paise), `tier_id` FK `(tier_id, show_id) → pricing_tiers`, `status` (`AVAILABLE` \| `HELD` \| `SOLD` \| `BLOCKED`), `hold_id` FK `(hold_id, show_id) → holds`, `hold_expires_at` |
| `hold_seats` | `hold_id`, `show_id`, `seat_id`, PK `(hold_id, seat_id)`, `UNIQUE (hold_id, show_id, seat_id)`, FKs to `holds(id, show_id)` and `seats(show_id, id)` |
| `bookings` | `id`, `show_id` FK, `hold_id`, `user_id` FK, `seat_id`, unique `ticket_code`, `price` (integer paise snapshot), `created_at` (UTC epoch ms), `UNIQUE (show_id, seat_id)`, FK `(hold_id, show_id, seat_id) → hold_seats` |
| `idempotency_keys` | PK `(user_id, key)`, `request_hash`, `response_json`, `status_code`, `created_at` |

### Why composite `(show_id, id)` and advisory locks?
- Seat `A1` in Show A is completely independent from seat `A1` in Show B at the PK, FK, unique booking constraint, cache, and SSE layers.
- Composite FKs guarantee a hold, seat, tier, and booking can never reference different shows.
- One active hold per customer per show is enforced with a transaction-scoped advisory lock on `(userId, showId)` (allowing the same customer to hold seats in multiple shows concurrently) followed by an `ACTIVE AND expires_at > now` check (allowing immediate rebooking after expiry without waiting for cleanup).

### Timestamp and currency convention
- All prices, totals, and revenue are stored and transferred as positive **integer paise** (INR).
- New catalog tables (`venues`, `events`, `shows`, `pricing_tiers`) store UTC `TIMESTAMPTZ`. Existing booking/hold/expiry timestamps remain UTC `BIGINT` epoch milliseconds for zero-downtime compatibility with Phase 1/2 history and lock-time deadline comparisons.

## c) Lock Ordering & Concurrency Guarantees

Every database transaction follows a strict deadlock-free lock order:

1. **Create hold (`POST /api/shows/:showId/holds` or `POST /api/holds`)**:
   - Idempotency advisory lock `(userId, key)`
   - Hold-owner advisory lock `(userId, showId)` (seed `42`)
   - `users` row `FOR KEY SHARE`
   - `shows` row `FOR SHARE` (validates published event, show status, booking window)
   - Requested `seats` `WHERE show_id = $1 AND id = ANY($2)` `ORDER BY row_label, number FOR UPDATE`
   - Samples `clock_timestamp()` after lock wait, validates availability (`SOLD`, `BLOCKED`, live `HELD`) and single active hold for `(userId, showId)`
2. **Pay hold (`POST /api/holds/:id/pay`)**:
   - Idempotency advisory lock `(userId, key)`
   - `holds` row `FOR UPDATE` (checks ownership and `ACTIVE` status)
   - `shows` row `FOR SHARE` (blocks payment if show/event cancelled/archived/draft)
   - Membership `seats` `ORDER BY row_label, number FOR UPDATE`
   - Samples `clock_timestamp()` after lock wait; rejects late payment with `410 HOLD_EXPIRED`; creates `booking_reference`, per-seat `ticket_code`, and `bookings` rows atomically
3. **Release hold (`DELETE /api/holds/:id`)**:
   - Idempotency advisory lock → `holds` row `FOR UPDATE` → membership `seats` `ORDER BY row_label, number FOR UPDATE`
4. **Admin mutations (tier price, seat block/unblock/tier change, show cancel/archive)**:
   - `shows` row `FOR UPDATE` (excludes concurrent holds/payments taking `FOR SHARE`)
   - Optional `seats` `ORDER BY row_label, number FOR UPDATE`
   - Never locks `holds` `FOR UPDATE` (checks live holds safely under the show lock)
   - Rejects unsafe changes with `409 ACTIVE_HOLDS_EXIST` or `409 UNSAFE_SEAT_CHANGE`; never deletes historical bookings or mutates `bookings.price`
5. **Expiry sweeper**:
   - `holds` `WHERE status = 'ACTIVE' AND expires_at <= now ORDER BY id FOR UPDATE SKIP LOCKED`
   - `seats` `ORDER BY show_id, row_label, number FOR UPDATE`
   - Clears only seats still owned by those holds; bumps SSE/cache versions **only** for affected `showId`s

## d) Show-Scoped SSE & Caching

- `server/services/events.js` tracks `globalVersion` + `showVersions` (`Map<showId, number>`) and `globalClients` + `showClients` (`Map<showId, Set<res>>`).
- Mutating show A increments only `showA`'s version and pushes `{"type":"seats-changed","showId":"showA","version":N}` to show A subscribers and global listeners. Show B subscribers receive nothing.
- `server/services/seats.js` caches each show's shared map independently in `sharedCaches` (`Map<showId, snapshot>`). Invalidating show A leaves show B warm and serving `304 Not Modified`.
- Each cache entry expires no later than the earliest active hold deadline, `booking_opens_at`, or `booking_closes_at`.
- Per-user projections (`mine`, `holdId`, `expiresAt`) and ETags remain isolated with `Vary: Cookie` and `Cache-Control: private, no-store`.

## e) API Reference Summary

### Public & Customer
| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/api/auth/me` | Public | Returns `{ user, csrfToken }` |
| POST | `/api/auth/signup` | Public + CSRF | Always creates `customer` |
| POST | `/api/auth/login` | Public + CSRF | Rotates session cookie & CSRF |
| POST | `/api/auth/logout` | Signed in + CSRF | Revokes session |
| GET | `/api/concerts` | Public | Filters: `q`, `city`, `genre`, `date` (`YYYY-MM-DD`), `featured` |
| GET | `/api/concerts/:idOrSlug` | Public | Published/cancelled concert + shows, tiers, price range, availability |
| GET | `/api/venues` | Public | Public venue directory |
| GET | `/api/shows/:showId` | Public | Show detail, venue, tiers, bookability |
| GET | `/api/shows/:showId/seats` | Public | Show seat map + ETag (`If-None-Match` → `304`) |
| GET | `/api/shows/:showId/seats/suggest?count=N` | Public | Best contiguous available block in show |
| GET | `/api/shows/:showId/events` | Public | Show-scoped SSE stream |
| GET | `/api/seats`, `/api/seats/suggest`, `/api/events` | Public | Backwards-compatible aliases (defaulting to `show_default`; `/api/events` accepts `?showId=`) |
| POST | `/api/shows/:showId/holds` | Signed in + CSRF + Idempotency | Atomically holds 1..6 seats in `:showId` |
| POST | `/api/holds` | Signed in + CSRF + Idempotency | Accepts `{ showId?, seatIds }` |
| POST | `/api/holds/:id/pay` | Owner + CSRF + Idempotency | Simulated payment; supports `{"simulate":"fail"}` → `402` |
| DELETE | `/api/holds/:id` | Owner + CSRF + Idempotency | Releases active hold |
| GET | `/api/bookings/mine` | Signed in | Enriched bookings grouped by hold with individual `ticketCode`s |
| GET | `/api/bookings/mine/:holdId` | Owner | Single booking receipt (`403 NOT_HOLD_OWNER` for non-owners) |
| GET | `/api/health` | Public | Liveness and counts (`seats`, `defaultShowSeats`, `events`, `shows`) |
| GET | `/api/stats` | Public | Global or `?showId=` aggregate counts & integrity status |
| GET | `/api/metrics` | Admin | Counters, latencies, `sseClients`, `sseClientsByShow`, `oversell` |

### Admin (`/api/admin/*` — requires authenticated admin + CSRF on mutations)
| Method | Path | Purpose |
|---|---|---|
| GET | `/api/admin/overview` | Total concerts, upcoming shows, tickets sold, simulated revenue, occupancy, per-show breakdown |
| GET / POST / PATCH | `/api/admin/concerts`, `/api/admin/concerts/:id` | List, create (`DRAFT`), edit, publish (`PUBLISHED`), unpublish (`DRAFT`), cancel (`CANCELLED`), archive (`ARCHIVED`) |
| GET / POST / PATCH | `/api/admin/venues`, `/api/admin/venues/:id` | List, create, and edit venues |
| GET / POST / PATCH | `/api/admin/shows`, `/api/admin/shows/:id` | List, create with atomic tier+seat generation, update schedule/venue/status |
| PATCH | `/api/admin/shows/:id/tiers/:tierId` | Edit tier name or price (blocked if live holds exist; never alters `SOLD` prices) |
| POST | `/api/admin/shows/:id/seats/update` | Batch `BLOCK`, `UNBLOCK`, or `SET_TIER` on `AVAILABLE`/`BLOCKED` seats only |
| GET | `/api/admin/shows/:showId/inventory` | Full seat map and tier breakdown for admin management |
| GET | `/api/admin/bookings` | Search (`q`), filter (`showId`, `eventId`, `status`), paginate (`page`, `pageSize`) |

## f) Error Codes

| HTTP | Code | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR` / `MISSING_IDEMPOTENCY_KEY` | Invalid input or missing header |
| 401 | `AUTH_REQUIRED` / `INVALID_CREDENTIALS` | Missing/expired session or bad credentials |
| 402 | `PAYMENT_FAILED` | Mock payment declined (hold remains retryable until expiry) |
| 403 | `INVALID_CSRF` / `ADMIN_REQUIRED` / `NOT_HOLD_OWNER` | CSRF, RBAC, or ownership failure |
| 404 | `NOT_FOUND` | Unknown/draft/archived concert, show, venue, seat, or hold |
| 409 | `EMAIL_TAKEN` / `SLUG_EXISTS` / `VENUE_EXISTS` / `VENUE_SCHEDULE_CONFLICT` / `NO_SHOWS` | Uniqueness or state precondition conflict |
| 409 | `SEAT_TAKEN` / `ACTIVE_HOLD_EXISTS` / `HOLD_ALREADY_PAID` / `SHOW_UNAVAILABLE` | Booking conflict or unavailable show |
| 409 | `ACTIVE_HOLDS_EXIST` / `UNSAFE_SEAT_CHANGE` | Unsafe admin modification blocked to protect active holds or sold seats |
| 410 | `HOLD_EXPIRED` | Hold deadline passed before payment |
| 422 | `IDEMPOTENCY_KEY_REUSED` | Reused key with different method, path (show), or canonical payload |
| 429 | `RATE_LIMITED` | IP, account, or auth rate limit exceeded |
| 500 | `INTERNAL_ERROR` | Unexpected error |

## g) Single-Server Scope

Consistent with Phase 3 goals, all caching, SSE subscriptions, rate limiting, latency metrics, and the expiry sweeper run in one Express process without Redis or microservices. Scaling beyond one process requires distributed cache invalidation, shared SSE pub/sub, and distributed rate limiting.
