# Concert Seat Booking

**Live demo:** <PASTE_RENDER_URL_HERE>

Demo data resets whenever the service restarts or spins down (SQLite lives on ephemeral storage). The free instance sleeps after about 15 minutes of inactivity, so the first request after that may take around a minute.

A concert ticket booking system for a 500-seat venue (10 rows x 50 seats) built to stay consistent under concurrent load. Users pick seats, place a time-limited hold while paying, and unpaid holds expire back to inventory. The core guarantee is strict: a seat can never be sold to two people, and nobody pays for a seat they do not get.

## Quick start

Requires **Node.js 18+** (uses native `fetch` and `crypto.randomUUID`; `better-sqlite3` v13+ bundles N-API prebuilt binaries so no local C++ compiler is needed on standard platforms).

```bash
npm install
npm run build
npm start
```

Then open `http://localhost:3000`. Open a second tab with `?user=user2` to act as a second user (each tab keeps its user in `sessionStorage`).

For local development with hot reload, run `npm run dev` (Vite UI on `http://localhost:5173`, Express API on `http://localhost:3000`). To wipe and re-seed the SQLite database while the server is stopped, run `npm run db:reset`.

| Variable | Default (`server/config.js`) | `.env.example` | Description |
|---|---|---|---|
| `PORT` | `3000` | `3000` | HTTP port for Express |
| `DB_PATH` | `./data/seats.db` (repo root) | `./data/seats.db` | SQLite database path (parent folder auto-created) |
| `HOLD_TTL_SECONDS` | `300` | `120` | Hold lifetime in seconds |
| `MAX_SEATS_PER_HOLD` | `6` | `6` | Maximum seats per hold request |
| `SEAT_ROWS` | `10` | — | Number of rows seeded (`A`–`J`) |
| `SEATS_PER_ROW` | `50` | — | Seats per row (`1`–`50`) |
| `SWEEP_INTERVAL_SECONDS` | `5` | — | Background expiry sweeper interval |
| `RATE_LIMIT_WINDOW_SECONDS` | `10` | — | Rate limiter window in seconds |
| `RATE_LIMIT_READ_MAX` | `120` | — | Max read requests per window (`userId + IP`) |
| `RATE_LIMIT_WRITE_MAX` | `20` | — | Max mutating requests per window (`userId + IP`) |

## Screenshot

`[Screenshot placeholder: add docs/screenshots/two-tabs-hold.png showing user1 (blue held seats) and user2 (yellow held seats) side by side after running the app]`

## How it works

### Seat states and state machine
Every seat is `AVAILABLE`, `HELD`, or `SOLD`. Creating a hold moves seats from `AVAILABLE` to `HELD`; paying moves them from `HELD` to `SOLD` (terminal); cancelling (`DELETE /api/holds/:id`) or expiry moves them back to `AVAILABLE`. See [ARCHITECTURE.md](ARCHITECTURE.md) for the full state diagram.

### Holds
`POST /api/holds` validates up to `MAX_SEATS_PER_HOLD` (6) seat IDs and runs inside a single SQLite `BEGIN IMMEDIATE` transaction. If every requested seat is `AVAILABLE` (or held by an already-expired hold), all seats are marked `HELD` together; if even one seat is `SOLD` or live-`HELD`, nothing changes and the server returns `409 SEAT_TAKEN`.

### Expiry
Hold expiry is stored as an integer epoch-millisecond timestamp (`expires_at`) computed on the server clock (`Date.now()`). Every seat read (`GET /api/seats`, `GET /api/stats`) and every mutation (`POST /api/holds`, `POST /api/holds/:id/pay`) checks `expires_at <= now` directly, so expired holds count as `AVAILABLE` immediately. A background sweeper (`server/services/sweeper.js`) runs every 5 seconds to mark stale `ACTIVE` holds as `EXPIRED` and reset their seats.

### Idempotency
Mutating endpoints require an `Idempotency-Key` header, scoped by `(user_id, key)` alongside a SHA-256 hash of `(method, path, canonicalBody, userId)` with sorted `seatIds`. Lookup, execution, and result persistence happen inside the same `BEGIN IMMEDIATE` transaction: duplicate requests return the stored response (including `402`/`403`/`404`/`409`/`410` failures) with `Idempotent-Replay: true`, while reusing a key with a different payload returns `422 IDEMPOTENCY_KEY_REUSED`. On the client (`client/src/idempotency.js`), a key is kept only when no definitive HTTP response arrives (network drop or 10s timeout) and discarded as soon as any HTTP response is received.

### Concurrency
SQLite runs in WAL mode with `foreign_keys = ON` and `busy_timeout = 5000`. All state-changing paths use `better-sqlite3`'s `.immediate()` transactions so the write lock is acquired before reading seat or hold state—check and write never separate across queries. Even if a bug bypassed application checks, `bookings.seat_id` has a database `UNIQUE` constraint as the final defence against double-selling.

### Live updates, caching, and ETag
Clients subscribe to `GET /api/events` (SSE) for `seats-changed` events whenever a hold, pay, release, or sweep mutates state (with a 25s heartbeat comment and a 10s fallback poll in the UI). On the server, `GET /api/seats` caches the shared computed seat map by monotonic state `version` and invalidates no later than the earliest active `expires_at`, then layers per-user `mine` fields and returns an `ETag` supporting `If-None-Match` (`304 Not Modified`).

### Price tiers and smart seat finder
Rows are seeded with three integer paise tiers (`A`–`B` = `500000` Premium, `C`–`E` = `300000` Standard, `F`–`J` = `150000` Economy), and the UI derives tiers directly from each seat's `pricePaise` column with a per-tier breakdown in the booking panel. `GET /api/seats/suggest?count=N` locates the closest contiguous available block to the center of the middle rows without holding it.

### Rate limiting and metrics
An in-memory fixed-window limiter (`server/middleware/rateLimit.js`) enforces `RATE_LIMIT_READ_MAX` (120) reads and `RATE_LIMIT_WRITE_MAX` (20) mutations per `RATE_LIMIT_WINDOW_SECONDS` (10s) keyed by `X-User-Id + IP`, returning `429 RATE_LIMITED` with `Retry-After` (the concurrency suite overrides both to `5000` on its spawned server so 200-way write and 500-way read stress tests do not trip it). `GET /api/metrics` exposes status-class counts, 409/410 counters, 5-minute p50/p99 hold and pay latencies, active SSE clients, and `oversell`.

### Mock payment
`server/services/payments.js` runs a synchronous mock payment inside the `POST /api/holds/:id/pay` transaction after verifying ownership and expiry. Passing `{"simulate":"fail"}` returns `402 PAYMENT_FAILED` while leaving the hold `ACTIVE` so the user can retry before expiry. A real payment gateway cannot sit inside a database transaction (holding a SQLite write lock across network I/O stalls writers and risks split-brain on timeout) and would instead use a two-phase flow.

## API reference with curl

```bash
BASE_URL="http://localhost:3000"
```

### Happy-path walkthrough and endpoints

1. **Health check (`GET /api/health`)**
   ```bash
   curl -s "$BASE_URL/api/health"
   # {"ok":true,"service":"seat-booking","time":"2026-12-09T08:00:00.000Z","seats":500,"dbPath":"...","holdTtlSeconds":300}
   ```

2. **List seats (`GET /api/seats`)** — optional `X-User-Id` (`user1`..`user5`) enables `mine: true` on your active holds:
   ```bash
   curl -s -H "X-User-Id: user1" "$BASE_URL/api/seats"
   # {"serverTime":1765267200000,"seats":[{"id":"A1","row":"A","number":1,"pricePaise":500000,"status":"AVAILABLE","mine":false}, ...]}
   ```
   Errors: `500 INTERNAL_ERROR`.

3. **Create hold (`POST /api/holds`)**
   ```bash
   curl -s -X POST "$BASE_URL/api/holds" \
     -H "Content-Type: application/json" \
     -H "X-User-Id: user1" \
     -H "Idempotency-Key: hold-a1-a2-1" \
     -d '{"seatIds":["A1","A2"]}'
   # 201: {"holdId":"hold_...","seatIds":["A1","A2"],"totalPaise":1000000,"expiresAt":1765267500000,"serverTime":1765267200000}
   ```
   Errors: `400 VALIDATION_ERROR`, `400 MISSING_USER`, `400 MISSING_IDEMPOTENCY_KEY`, `404 NOT_FOUND`, `409 SEAT_TAKEN`, `422 IDEMPOTENCY_KEY_REUSED`, `500 INTERNAL_ERROR`.

4. **Pay for hold (`POST /api/holds/:id/pay`)** — pass `{"simulate":"fail"}` to trigger `402 PAYMENT_FAILED`:
   ```bash
   curl -s -X POST "$BASE_URL/api/holds/<holdId>/pay" \
     -H "Content-Type: application/json" \
     -H "X-User-Id: user1" \
     -H "Idempotency-Key: pay-a1-a2-1" \
     -d '{}'
   # 200: {"holdId":"hold_...","bookingIds":["bkg_...","bkg_..."],"seatIds":["A1","A2"],"totalPaise":1000000,"paymentReference":"pay_..."}
   ```
   Errors: `400 VALIDATION_ERROR`, `400 MISSING_USER`, `400 MISSING_IDEMPOTENCY_KEY`, `402 PAYMENT_FAILED`, `403 NOT_HOLD_OWNER`, `404 NOT_FOUND`, `409 HOLD_ALREADY_PAID`, `410 HOLD_EXPIRED`, `422 IDEMPOTENCY_KEY_REUSED`, `500 INTERNAL_ERROR`.

5. **Release hold (`DELETE /api/holds/:id`)**
   ```bash
   curl -s -X DELETE "$BASE_URL/api/holds/<holdId>" \
     -H "X-User-Id: user1" \
     -H "Idempotency-Key: del-hold-1"
   # 200: {"holdId":"hold_...","status":"CANCELLED"}
   ```
   Errors: `400 MISSING_USER`, `400 MISSING_IDEMPOTENCY_KEY`, `403 NOT_HOLD_OWNER`, `404 NOT_FOUND`, `409 HOLD_ALREADY_PAID`, `422 IDEMPOTENCY_KEY_REUSED`, `500 INTERNAL_ERROR`.

6. **Stats and integrity check (`GET /api/stats`)**
   ```bash
   curl -s "$BASE_URL/api/stats"
   # {"ok":true,"serverTime":1765267210000,"seats":{"total":500,"available":498,"held":0,"sold":2},"holds":{"active":0,"paid":1,"cancelled":0,"expired":0},"bookings":{"count":2,"revenuePaise":1000000},"violations":[]}
   ```
   Errors: `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

7. **Suggest best N adjacent seats (`GET /api/seats/suggest?count=4`)**
   ```bash
   curl -s "$BASE_URL/api/seats/suggest?count=4"
   # {"seatIds":["E24","E25","E26","E27"],"row":"E","totalPaise":1200000}
   ```
   Errors: `400 VALIDATION_ERROR`, `404 NOT_FOUND`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

8. **My paid bookings (`GET /api/bookings/mine`)**
   ```bash
   curl -s -H "X-User-Id: user1" "$BASE_URL/api/bookings/mine"
   # {"bookings":[{"holdId":"hold_...","seatIds":["A1","A2"],"totalPaise":1000000,"paymentReference":"pay_...","createdAt":1765267205000}]}
   ```
   Errors: `400 MISSING_USER`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

9. **Live SSE events (`GET /api/events`) and metrics (`GET /api/metrics`)**
   ```bash
   curl -N "$BASE_URL/api/events"
   curl -s "$BASE_URL/api/metrics"
   ```

10. **Reset all seats to unsold (`POST /api/reset`)**
    ```bash
    curl -s -X POST "$BASE_URL/api/reset"
    # {"ok":true,"seats":500}
    ```

## Error codes

All errors return `{ "error": { "code": "...", "message": "..." } }`:

| HTTP | Code | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Bad input (empty seat list, too many seats, malformed ids) |
| 400 | `MISSING_USER` | `X-User-Id` missing or not a valid user |
| 400 | `MISSING_IDEMPOTENCY_KEY` | Required header absent on a mutating request |
| 402 | `PAYMENT_FAILED` | Mock payment declined |
| 403 | `NOT_HOLD_OWNER` | Hold belongs to another user |
| 404 | `NOT_FOUND` | Unknown route, seat, or hold |
| 409 | `SEAT_TAKEN` | At least one requested seat is not available |
| 409 | `HOLD_ALREADY_PAID` | Hold was already paid |
| 410 | `HOLD_EXPIRED` | Hold expired (server-time check) |
| 422 | `IDEMPOTENCY_KEY_REUSED` | Same key sent with a different request body |
| 429 | `RATE_LIMITED` | Rate limit exceeded (`Retry-After` header set) |
| 500 | `INTERNAL_ERROR` | Unexpected failure |

## Testing

Run the self-contained concurrency suite against an isolated temporary SQLite database and random port:

```bash
npm test
```

What the 7 tests prove:
- `[1/7]` 200 concurrent holds on one seat: exactly 1 wins (`201`) and 199 receive `409 SEAT_TAKEN`.
- `[2/7]` 100 overlapping multi-seat holds (3–6 seats from a 12-seat pool): pairwise disjoint winners and zero partial locks.
- `[3/7]` Expiry frees seats immediately on read/hold before the 5s sweeper, expired pay returns `410 HOLD_EXPIRED`, and the sweeper cleans up stale holds.
- `[4/7]` 20 parallel identical holds and pays with the same `Idempotency-Key` produce 1 booking and 19 `Idempotent-Replay: true` responses, plus `422` on body mismatch.
- `[5/7]` Sequential and 10-way parallel double pay return `409 HOLD_ALREADY_PAID`, and non-owner pay returns `403 NOT_HOLD_OWNER`.
- `[6/7]` `/api/stats` reports `ok: true` with 0 violations, matches the test harness's independent sold count, and read-only SQLite inspection confirms the `UNIQUE` index on `bookings.seat_id`.
- `[7/7]` 500 parallel `GET /api/seats` requests return consistent cached data and `ETag` (`304` on `If-None-Match`), and an expired hold immediately shows `AVAILABLE` through the cache.

Running `npm test` writes the report to `docs/concurrency-test-output.txt`. To verify the tests genuinely catch races (sanity check), temporarily switch `.immediate()` to deferred `tx()` or bypass the availability check in `server/services/holds.js` and re-run `npm test` to confirm Tests 1–2 fail before reverting.

```text
[Run `npm test` locally and paste docs/concurrency-test-output.txt here]
```

## Design note: scaling to 50,000 seats and 500,000 users in ten minutes

1. **Know the load.** 500,000 users in 10 minutes averages roughly 830 requests per second, but real on-sale traffic spikes 10–50x in the first few seconds, and most requests are seat-map reads and refreshes rather than writes. The primary bottleneck is hot-spot contention on a small slice of desirable seats, not raw total volume.
2. **Cheap reads.** Do not let seat-map reads hit the primary database. Represent the 50,000-seat availability map compactly in memory or Redis (a bitmap is a few KB), serve it through a CDN or edge cache with a 1–2 second TTL, and push incremental seat changes over SSE or WebSockets instead of 500,000 clients polling every 2 seconds; a slightly stale map is acceptable because the hold step performs the authoritative check.
3. **Atomic holds at scale.** Keep hold creation strictly atomic by putting a Redis Lua script (all-or-none seat locking with TTL keys) in front, or by executing Postgres conditional `UPDATE`s / `SELECT ... FOR UPDATE` with seat IDs locked in sorted order to avoid deadlocks. Shard inventory by show or venue section so hot sections never block unrelated ones, while keeping the database `UNIQUE` constraint on `bookings(seat_id)` as the final defence, exactly as in this project.
4. **Expiry without a global scan.** Use native key TTLs (Redis) or evaluate `expires_at <= now` against server time on every read and write, using a background reaper only for cleanup, as in this project. Never depend on the reaper for correctness.
5. **Payment safety.** Move to a two-phase flow: create the hold, create a payment intent with an idempotency key, confirm via the gateway webhook, and then insert bookings. Handle the race where payment completes just after hold expiry by re-checking the seats and triggering an automatic refund if they were already claimed; never invoke an external payment gateway inside a database transaction.
6. **Protect the system.** Place a virtual waiting room in front of the booking flow to admit users at a sustainable rate, rate-limit per user and IP, filter bots, run stateless app servers behind a load balancer with per-show connection caps, and load-test using a scaled-up version of `scripts/concurrency-test.js`. Track hold-conflict rate, p99 latency, and oversell count (must stay zero) as key metrics.

This project already implements atomic holds, server-time expiry, the database `UNIQUE` constraint, and idempotency keys; it does not yet implement read caching, a virtual queue, or sharding.

## Deploy to Render

This repository includes a [render.yaml](render.yaml) Blueprint and `.node-version` (`20`) to deploy the Express API and built React client as a single web service:

- **Build command:** `npm install --include=dev && npm run build` (installs Vite from `devDependencies` and builds `client/dist`)
- **Start command:** `npm start`
- **Health check:** `/api/health`
- **Environment variables:** `NODE_VERSION=20`, `DB_PATH=/tmp/seats.db`, `HOLD_TTL_SECONDS=120`, `MAX_SEATS_PER_HOLD=6` (Render injects `PORT` automatically)

This service must run as a **single instance**: SQLite is single-writer on local ephemeral storage and the expiry sweeper runs in-process, so horizontal scaling would split database state and break the atomic hold and no-oversell guarantees. See the [design note](#design-note-scaling-to-50000-seats-and-500000-users-in-ten-minutes) above for how to evolve this to multiple instances.

## Limitations and what I would do next

- Mock synchronous payment instead of an external gateway with webhooks and refunds.
- Five fixed demo users (`user1`..`user5`) via `X-User-Id` instead of real authentication.
- Single-node Express + SQLite instead of horizontally scaled stateless servers with Postgres/Redis.
- No virtual waiting room or rate limiting for flash-sale traffic spikes.

## Project structure

```text
├── server/
│   ├── index.js               # Express app, API routing, static SPA serving, sweeper startup
│   ├── config.js              # Env-based server & DB configuration
│   ├── db.js                  # SQLite connection, WAL pragmas, schema & indexes
│   ├── seed.js                # Idempotent 500-seat seeder (tiered paise pricing)
│   ├── errors.js              # AppError and normalized error formatting
│   ├── middleware/user.js     # X-User-Id validation (user1..user5)
│   ├── routes/                # Thin HTTP route handlers (seats, holds, stats)
│   └── services/              # Transactional hold/pay/idempotency/sweeper/stats logic
├── client/
│   ├── vite.config.js         # Vite config with /api proxy for dev
│   └── src/                   # React seat-picker UI, polling/countdown hooks, idempotency client
├── scripts/
│   ├── concurrency-test.js    # Self-contained 6-test concurrency & invariant suite
│   ├── reset-db.js            # Deletes SQLite DB, -wal, and -shm files
│   └── smoke.sh               # Curl smoke test script
├── ARCHITECTURE.md            # State machine, API contracts, error codes, and data model
├── .env.example               # Sample environment variables
└── package.json               # Root workspace scripts (dev, build, start, test)
```
