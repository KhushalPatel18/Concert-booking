# Encore — Architecture

## Runtime boundaries

One Vercel project owns the origin. [vercel.json](vercel.json) routes static files and the React SPA to `client/dist` and forwards all API methods to [api/handler.js](api/handler.js). The function exports [server/app.js](server/app.js), which contains the existing Express API, middleware and JSON error handling. Importing it opens no socket, starts no cleanup timer and performs no database writes. Neither the build nor function startup runs migrations or seeds.

[server/index.js](server/index.js) is the conventional host. It verifies the schema, seeds missing catalog entries, serves the same build and starts a listener with optional cleanup and SSE. Development uses Vite's same-origin proxy.

Each warm function instance reuses a `pg.Pool` with four connections by default, zero minimum and a five-second idle timeout. [attachDatabasePool](https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package) lets Fluid compute clean up idle connections before suspension. The cap applies per instance. Runtime traffic goes through Neon's pooler with verified TLS. Only the migration CLI requires the matching direct Neon connection. Transactions use one checked-out client from BEGIN through COMMIT or ROLLBACK. A failed rollback discards the connection. A finally block releases it.

## Database and ownership

[Numbered migrations](server/migrations) run under a PostgreSQL advisory lock. The application tracks completed files in `schema_migrations`.

- `users` and `sessions` store accounts and expiring bearer-token digests. Original pre-account owners are archived without credentials. Their history remains intact.
- `events`, `venues` and `shows` store the catalog. Each show has a booking window, status, venue, seat dimensions and pricing tiers. Pricing is integer paise throughout.
- `seats` uses `(show_id, id)` as its primary key. A1 in two shows represents independent inventory. Seat state is AVAILABLE, HELD, BLOCKED or SOLD. Foreign keys link tiers and holds within a show.
- `holds` stores the customer, show, total, deadline, status and payment and booking references. `hold_seats` preserves historical membership. The seat's current `hold_id` determines which hold controls it.
- `bookings` stores one immutable sale per seat with a price snapshot and unique ticket code. `UNIQUE (show_id, seat_id)` prevents a second sale even if application code makes a mistake.
- `idempotency_keys` stores the customer, request key, canonical request digest, HTTP status and JSON response.
- `rate_limits` holds hashed bucket identifiers, counters and reset timestamps. Migration 004 adds an expiry index.

## What happens when two functions compete

1. Express validates the session and CSRF token. Each booking mutation requires an `Idempotency-Key`. PostgreSQL takes a transaction advisory lock for that account and key **before lookup**. A second request waits even if the first row has yet to be inserted. A fresh READ COMMITTED statement then sees the committed result. A reused key with a different method, URL or canonical body returns 422.
2. Hold creation also locks the customer/show pair. This serializes disjoint requests from different sessions for the same account and show. Different shows remain independent. A shared show lock coordinates with admin changes. The transaction reads the event status after that wait.
3. Seat rows are locked with `FOR UPDATE` in row and seat-number order. PostgreSQL returns the latest committed version after any wait. The transaction samples the database clock, checks the booking window, every requested seat and any unexpired hold for this account and show. If one requested seat is taken, the entire set is rejected.
4. The successful transaction writes the hold, memberships, prices and seat deadlines together. The replay response commits with the mutation. A database error rolls back both. Replays never trigger another payment or seat-change event.
5. Payment locks the hold, checks the owner, locks the show and member seats in the same venue order, then rechecks the database deadline and current seat assignment. A successful mock payment stores the receipt and tickets and marks the seats sold. A second key sees the paid state. An identical retry replays the original response. A simulated decline leaves the hold available for a fresh attempt until expiry. There are no payment network calls.

## Expiry and price changes

The database clock decides whether a hold is live. A row marked ACTIVE with `expires_at <= now` has already expired. No worker needs to be running at the deadline. Seat maps, suggestions, discovery, stats, admin search and hold checks use effective availability. The countdown uses the server time offset.

A new reservation can overwrite an expired seat assignment under its seat lock. It avoids locking unrelated members of the old hold. On the function path, fully displaced holds can be marked EXPIRED using `SKIP LOCKED`. This avoids waiting on a checkout that already owns the old hold lock. Untouched or partially displaced rows can retain their physical status until another operation cleans them. A late payment returns 410. Cancellation or cleanup only releases seats still HELD by the original hold.

Admin pricing changes lock the show, tier and its seats in venue order. A live hold prevents a price change. Eligible unsold seats, including expired inventory, receive the new price. Admin seat edits detach expired assignments under lock. New holds and released seats use current tier prices, while SOLD seats and purchase history retain paid prices.

## Live availability and privacy

The seat endpoint advertises the transport in `X-Seat-Updates`. The browser requests the selected show only, stops on hide or unmount and refreshes on visibility, focus, mutations and countdown expiry. A pending refresh coalesces follow-up requests. An unchanged result returns 304.

- **Vercel** uses a four-second delay after completion. Event endpoints return 204 to stop obsolete EventSource clients reconnecting. Each map read uses one PostgreSQL statement covering show metadata, seats, holds, tiers and time. The database computes a viewer-specific ETag including live deadlines and booking-window transitions. Unchanged polls omit the inventory payload on the Neon connection. Each poll still scans inventory and costs a request. No function-local seat cache is consulted.
- **Conventional hosting** uses show-specific SSE and a ten-second fallback poll. Version changes are published only after commit. Cache lifetime is capped by the next expiry or booking-window transition. This cache and event path is for a single persistent instance.

Only the owner sees hold IDs and deadlines. API responses prevent browser and CDN caching. Seat projections vary by cookie. Public stats are aggregated. Operational metrics require admin access. Latency counters are local to one process and never participate in a booking decision.

## Security

Signup grants the customer role. The server checks names, normalized email and passwords, and hashes passwords with Argon2id. Login rotates a random session token. PostgreSQL stores its SHA-256 digest, joins the current role and checks expiry on every authenticated request. Logout revokes the token across instances. Production cookies use `__Host-concert`, `Secure`, `HttpOnly`, `SameSite=Lax` and root path. A stable `SESSION_SECRET` signs per-cookie CSRF tokens, including before login. Every mutation validates the token. Ticket downloads escape dynamic HTML.

[Verified Vercel ingress](https://vercel.com/docs/headers/request-headers) supplies `x-vercel-forwarded-for`. Only the platform runtime uses that single validated IP. Conventional Express ignores proxy headers by default. The limiter applies separate IP, account and authentication budgets. Concurrent requests for one bucket in one event-loop turn share an atomic PostgreSQL increment. The returned range assigns each request a position. No instance keeps a local allowance. A database error fails the request. Expired windows reset on access and occasional requests prune expired buckets and sessions in bounded batches.

The destructive reset route is absent from the function. The conventional test harness requires explicit test mode, matching local test database URLs, a generated isolated schema, an admin session and CSRF.

## API surface

- **Auth** `GET /api/auth/me`, `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`
- **Discovery** `GET /api/concerts`, `GET /api/concerts/:idOrSlug`, `GET /api/venues`, `GET /api/shows/:showId`
- **Seats & SSE** `GET /api/shows/:showId/seats`, `GET /api/shows/:showId/seats/suggest`, `GET /api/shows/:showId/events` (plus backwards-compatible `/api/seats`, `/api/seats/suggest`, `/api/events`)
- **Booking (`X-CSRF-Token` + `Idempotency-Key`)** `POST /api/shows/:showId/holds`, `POST /api/holds`, `POST /api/holds/:id/pay`, `DELETE /api/holds/:id`
- **Tickets & Observability** `GET /api/bookings/mine`, `GET /api/bookings/mine/:holdId`, `GET /api/health`, `GET /api/stats` (optional `?showId=`), `GET /api/metrics` (admin)
- **Admin (`/api/admin/*`, `requireUser` + `requireAdmin` + `requireCsrf` on writes):** `overview`, `concerts` CRUD/status, `venues` CRUD, `shows` CRUD/status, `shows/:id/tiers/:tierId`, `shows/:id/seats/update`, `shows/:showId/inventory`, `bookings` (search/filter/paginate)

## Frontend design system

- **Tokens** `client/src/tokens.css` (deep charcoal `#0c0c0e`/`#141417`, warm off-white `#f5f2eb`, single accent `#e86a33`, `Fraunces` display + `Inter` UI + system fallbacks, `prefers-reduced-motion`, `@media print`)
- **Shared primitives** `client/src/components.css` & `client/src/components/ui.jsx` (`BrandMark`, `Badge`, `SkeletonGrid`, `EmptyState`, `ConfirmModal`, `Footer`)
- **Pages** `client/src/pages.css` (discovery hero/filters/grid, event banner, booking stepper, zoomable/scrollable seat map with zoom controls `75%–130%`, sticky checkout summary, booking confirmation, perforated digital pass stubs with `TKT-...` codes, sidebar admin console with real-data occupancy and simulated revenue charts)
