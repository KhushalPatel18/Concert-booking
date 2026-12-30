# Concert Seat Booking

A React + Vite seat picker and Express API for a 500-seat venue. PostgreSQL keeps holds, sales, payment references and retry results across server restarts. One Express instance serves the UI and publishes live changes over Server-Sent Events (SSE).

**Demo only.** Anyone can select any of the five demo users or invoke `POST /api/reset`. Reset permanently clears the entire show's bookings, holds and replay history. Use a dedicated demo database and keep real ticket data out of this deployment.

## Quick start

Use Node.js 22 LTS, npm, and a running PostgreSQL server. Stop the old development server before installing so Windows can release any loaded native modules. This project was tested with PostgreSQL 18. If using a version manager, select the version in `.node-version`.

1. In a terminal with PostgreSQL's `bin` directory on the path, create two databases. These examples use an existing local administrative role named `postgres`. Substitute your own role or create the databases in pgAdmin. The app role needs permission to create tables. The test role needs permission to create schemas in the test database.

   ```sh
   createdb -h 127.0.0.1 -U postgres concert
   createdb -h 127.0.0.1 -U postgres concert_test
   ```

2. Copy `.env.example` to `.env` in the repository root (`Copy-Item .env.example .env` in PowerShell or `cp .env.example .env` in a POSIX shell). Set the local usernames and URL-encoded passwords for `DATABASE_URL` and `TEST_DATABASE_URL`. The server and CLI scripts read this file automatically. Shell variables take precedence. Never commit credentials.

3. From the repository root run the following commands.

   ```sh
   npm ci --include=dev
   npm run db:migrate
   npm run db:seed
   npm run build
   npm start
   ```

Open [localhost:3000](http://localhost:3000) and a second tab with [user2](http://localhost:3000/?user=user2). Each tab keeps its demo user in session storage. For hot reload run `npm run dev` with Express on port 3000 and Vite on port 5173.

### Use Neon for PostgreSQL

[neon.ts](neon.ts) is Neon CLI configuration. The app stays in JavaScript and uses the existing Express server and `pg` pool. PostgreSQL is the only Neon service this app needs. The web app still runs on your own Node host.

On a new machine use [Neon CLI](https://neon.com/docs/cli/init) to link the intended project and branch. In an already linked checkout, run `neon env pull` to refresh the credentials. To apply configuration changes, review `neon config plan` and run `neon deploy`. Check the target branch before applying migrations. The generated `.neon` link and local credentials are gitignored.

The server and database commands read the root `.env` if present, otherwise `.env.local`, matching the CLI's default destination. Keep the [pooled and direct URLs](https://neon.com/docs/connect/connection-pooling) for the same database together. The pooled `DATABASE_URL` handles app traffic, including transactions, and `npm run db:migrate` uses `DATABASE_URL_UNPOOLED` when supplied. If you override `DATABASE_URL` in the shell, pass both URLs there or migrations will use the shell's single URL.

After linking, run `npm run db:migrate`, `npm run db:seed`, `npm run build` and `npm start`. Check `/api/health`, `/api/seats` and `/api/stats`. Keep `TEST_DATABASE_URL` pointed at a separate local database. Never use reset to verify a live database.

If your system resolver refuses Neon DNS lookups, optionally set `NEON_DNS_SERVERS` in the local environment file to a comma-separated list of trusted DNS resolver IPs. This affects only IPv4 address resolution for PostgreSQL sockets to `*.neon.tech`. TLS still verifies the original hostname. Leave it unset on networks where DNS works. The periodic sweeper queries PostgreSQL even when nobody is using the UI, so stop local servers after testing to allow idle compute to suspend.

### What happens to the data

- `npm run db:migrate` applies pending SQL files from [server/migrations](server/migrations) in filename order inside a transaction. Add new numbered files for future changes. The migration ledger records each applied filename.
- `npm run db:seed` inserts missing seats with `ON CONFLICT (id) DO NOTHING`. Startup runs the same insert before listening. Repeats preserve seat prices, existing holds and sold seats.
- `npm run db:reset` is **destructive**. It targets `DATABASE_URL`. Only run it against a disposable demo database with Express stopped so its in-memory cache cannot go stale.
- This is a fresh PostgreSQL schema. Previous local SQLite files stay untouched and are not imported. Keep those files and their associated WAL together if you need to migrate historical demo data separately.

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | Required | PostgreSQL connection URL for the app and database commands |
| `DATABASE_URL_UNPOOLED` | Same as `DATABASE_URL` | Direct PostgreSQL connection for CLI migrations |
| `NEON_DNS_SERVERS` | System resolver | Optional DNS override for Neon database hosts |
| `TEST_DATABASE_URL` | Required for tests | Separate local database ending in `_test` |
| `DATABASE_SSL_CA` | Node trust store | Optional file path to a provider's trusted PEM CA bundle |
| `PORT` | 3000 | Express port |
| `HOLD_TTL_SECONDS` | 300 | Lifetime in seconds. The example file and Render set 120 |
| `MAX_SEATS_PER_HOLD` | 6 | Maximum seats in one request, matching the UI |
| `SEAT_ROWS`, `SEATS_PER_ROW` | 10, 50 | Seed layout A–J, 1–50 |
| `SWEEP_INTERVAL_SECONDS` | 5 | Expired hold cleanup interval |
| `RATE_LIMIT_WINDOW_SECONDS` | 10 | Rate limiter window |
| `RATE_LIMIT_READ_MAX`, `RATE_LIMIT_WRITE_MAX` | 120, 20 | Read and write requests per user and IP per window |

## How it works

### Holds and double booking

A seat moves from `AVAILABLE` to `HELD` to `SOLD`. Cancellation or expiry returns an unpaid seat to inventory. For example, if two users request A1+A2 and A2+A3, both transactions need A2. PostgreSQL lets one lock it first. The other waits, checks the updated row, then returns `409 SEAT_TAKEN` without changing the other seat.

Every hold locks the full requested set with `SELECT ... ORDER BY row_label, number FOR UPDATE` and validates availability before making changes. Consistent lock ordering prevents opposing requests from acquiring the same seats in reverse order. Payment locks the hold and its seats, verifies ownership and expiry, and writes one booking per seat. `UNIQUE (seat_id)` on `bookings` is the final database safeguard. See the [transaction details](ARCHITECTURE.md#g-transaction-order-and-expiry).

### Expiry and payments

The decision time comes from PostgreSQL's `clock_timestamp()` after lock acquisition. Deadlines are epoch milliseconds. A past deadline frees a seat for reads and new holds immediately. Cleanup runs later and only clears seats still assigned to that hold. A late payment returns `410 HOLD_EXPIRED`.

The mock payment makes no network requests. Passing `{"simulate":"fail"}` returns `402 PAYMENT_FAILED` and leaves the hold available for a retry with a fresh key until expiry. A successful payment stores the reference on the paid hold, with the same prices and receipt visible after restart.

### Idempotency

Hold, pay and release require an `Idempotency-Key`. A PostgreSQL transaction advisory lock serializes requests for the same user and key, including the first insertion. The transaction checks the saved request hash, performs the operation and stores the response. Retries get the original status and JSON with `Idempotent-Replay: true`, including deterministic business errors. A different method, target or canonical payload returns `422 IDEMPOTENCY_KEY_REUSED`. The client reuses the key after a network failure or timeout.

### Live updates, caching, and ETag
Clients subscribe to `GET /api/events` (SSE) for `seats-changed` events whenever a hold, pay, release, or sweep mutates state (with a 25s heartbeat comment and a 10s fallback poll in the UI). On the server, `GET /api/seats` caches the shared computed seat map by monotonic state `version` and invalidates no later than the earliest active `expires_at`, then layers per-user `mine` fields and returns an `ETag` supporting `If-None-Match` (`304 Not Modified`).

### Price tiers and smart seat finder
Rows are seeded with three integer paise tiers (`A`–`B` = `500000` Premium, `C`–`E` = `300000` Standard, `F`–`J` = `150000` Economy), and the UI derives tiers directly from each seat's `pricePaise` column with a per-tier breakdown in the booking panel. `GET /api/seats/suggest?count=N` locates the closest contiguous available block to the center of the middle rows without holding it.

### Rate limiting and metrics
An in-memory fixed-window limiter (`server/middleware/rateLimit.js`) enforces `RATE_LIMIT_READ_MAX` (120) reads and `RATE_LIMIT_WRITE_MAX` (20) mutations per `RATE_LIMIT_WINDOW_SECONDS` (10s) keyed by `X-User-Id + IP`, returning `429 RATE_LIMITED` with `Retry-After` (the concurrency suite overrides both to `5000` on its spawned server so 200-way write and 500-way read stress tests do not trip it). `GET /api/metrics` exposes status-class counts, 409/410 counters, 5-minute p50/p99 hold and pay latencies, active SSE clients, and `oversell`.

## API reference with curl

```bash
BASE_URL="http://localhost:3000"
```

### Happy-path walkthrough and endpoints

1. **Health check (`GET /api/health`)**
   ```bash
   curl -s "$BASE_URL/api/health"
   # {"ok":true,"service":"seat-booking","time":"2026-12-09T08:00:00.000Z","seats":500,"dbPath":"postgresql","holdTtlSeconds":300}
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

10. **Destructive demo reset of all seats (`POST /api/reset`)**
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

Run `npm test` with PostgreSQL running and `TEST_DATABASE_URL` configured. The harness requires a loopback host, a database name ending in `_test` and a name different from the application database. It creates a random schema, limits the search path to that schema, runs migrations and seed, starts Express on a temporary port and drops the schema at the end. It never falls back to `DATABASE_URL`. No running app is needed.

The report goes to `docs/concurrency-test-output.txt`. Set `TEST_SEED` to reproduce the random seat selections from a previous run.

| Test | What it verifies |
|---|---|
| 1 | 200 simultaneous requests for one seat produce one winner and 199 conflicts |
| 2 | 100 overlapping requests for 3–6 seats from a 12-seat pool leave no partial holds |
| 3 | A seat is available before cleanup, stale payment returns 410 and the sweeper physically releases expired seats |
| 4 | 20 identical holds and 20 identical payments each execute once, with 19 replays and 422 on key misuse |
| 5 | Different payment keys still produce one winner, and another user cannot pay |
| 6 | The independent booking tally, integrity checks and PostgreSQL unique constraint agree |
| 7 | 500 concurrent reads match, conditional GET returns 304 and expiry invalidates the ETag |
| 8 | Decline, retry, all three tiers, integer totals, history and receipt replay survive an Express restart |
| 9 | A payment that waits for a seat lock past expiry fails |
| 10 | Payment and release racing each other leave both seats in the same state |
| 11 | A forced write failure rolls back the hold, SSE skips failures and replays, and suggestions, metrics and reset work |

The optional Bash walkthrough in `scripts/smoke.sh` writes bookings. It requires `BASE_URL` pointing to a separate loopback test server with a fresh disposable database and `HOLD_TTL_SECONDS=5`.

## Design note for 50,000 seats and 500,000 users in ten minutes

1. **Model the peak.** 500,000 arrivals over ten minutes average about 833 per second. Load-test the first minute separately and include repeated reads and contention on the most popular seats.
2. **Limit admission.** Put a waiting room ahead of the API. Admit users at a rate the database can sustain and cap connections across application pools. Measure conflicts, queue depth and p99 latency.
3. **Reduce read traffic.** Distribute compact per-section availability maps through a shared cache. Publish changes after commit and let reconnecting clients retrieve a fresh snapshot. Test cache invalidation and SSE delivery across processes before increasing the instance count.
4. **Keep reservations atomic.** Partition inventory by show. Keep each multi-seat reservation on one database, take row locks in a stable order and scope the unique booking constraint to the show and seat.
5. **Make cleanup incremental.** Use the hold expiry index and bounded batches of expired rows with `SKIP LOCKED`. Every read and write still checks the deadline.
6. **Separate real payments.** Persist an intent, contact the provider outside the database transaction and finalize from an idempotent confirmation. Recheck ownership and expiry before committing, and reconcile or refund a late charge when seats are gone.

## Deploy to Render

[render.yaml](render.yaml) defines a **single web instance**. It provisions no database. Use an existing managed PostgreSQL database dedicated to this demo.

1. Obtain a PostgreSQL URL from the provider. Use a reachable endpoint with a hostname covered by the certificate, allow network access from your web service, and provide a role that can run the migrations and write the tables.
2. Set `DATABASE_URL` as a secret on the web service. The [Render Blueprint](https://render.com/docs/blueprint-spec) uses `sync: false`. Enter the secret on initial creation or set it manually on an existing service. For Neon, also set `DATABASE_URL_UNPOOLED` as a service secret for migrations. Leave `TEST_DATABASE_URL` unset in deployment.
3. Remote connections use verified TLS by default. `sslmode=require`, `verify-ca` and `verify-full` use certificate and hostname verification. For a private CA, mount the provider's PEM bundle as a secret file and set `DATABASE_SSL_CA` to its path. Only loopback hosts default to unencrypted connections. Use `sslmode=verify-full` to enable TLS there. The [pg TLS options](https://node-postgres.com/features/ssl) are configured separately from the URL.
4. The build runs `npm ci --include=dev && npm run build`. Startup runs `npm run db:migrate && npm start`, which also seeds missing seats. Verify `GET /api/health` reports 500 seats. The compatibility field `dbPath` contains only `"postgresql"`.

The managed database retains state independently of the web service's filesystem. The cache, SSE clients, counters, rate limits and sweeper are local to one Node process. Running multiple instances would require coordinated invalidation and event delivery. This demo still uses mock payments, five selectable identities and a public reset. Authentication and access controls belong to a later phase.

## Project structure

```text
server/
  config.js, db.js            Environment, TLS, pool, transaction helper and clock
  migrate.js, migrations/     Versioned SQL and migration runner
  seed.js                     Idempotent seat catalog
  index.js, middleware/       Express, startup, rate limiting and demo users
  routes/, services/          API handlers, transactions, cache, SSE and metrics
client/                       React, Vite, countdown, tickets and seat finder
scripts/
  concurrency-test.js         HTTP contention tests and server lifecycle
  postgres-tests.js           Restart, lock timing, rollback and live events
  test-database.js            Database safety checks and disposable schemas
  reset-db.js, smoke.sh       Explicit reset and local smoke walkthrough
```
