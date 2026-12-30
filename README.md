# Concert Seat Booking

A React and Vite seat picker with an Express API and PostgreSQL. Guests can browse 500 seats and find adjacent seats. Customers can reserve up to six seats together, pay through the local mock and revisit their tickets. Accounts, sessions, bookings and retry responses survive server restarts.

The application uses one Express instance and a same-origin UI. It uses JavaScript throughout. [neon.ts](neon.ts) configures PostgreSQL for the Neon CLI. Authentication runs in Express without a separate provider.

## Quick start

Use Node.js 22 LTS (22.12 or newer in the 22.x line), npm and PostgreSQL. Select [.node-version](.node-version) if using a version manager. On Windows, stop development servers before reinstalling dependencies so native modules are unlocked.

1. Create application and test databases on a local PostgreSQL server. Substitute your role for `postgres` or use pgAdmin. The app role needs permission to create tables. The test role needs permission to create schemas in the test database.

   ```sh
   createdb -h 127.0.0.1 -U postgres concert
   createdb -h 127.0.0.1 -U postgres concert_test
   ```

2. For a new local setup, copy [.env.example](.env.example) to `.env` in the repository root. Fill in the local usernames and URL-encoded passwords for `DATABASE_URL` and `TEST_DATABASE_URL`. If the checkout is already linked to Neon, preserve its environment file and use shell overrides for local runs. Check the target before applying migrations.

3. Run these commands from the repository root.

   ```sh
   npm ci --include=dev
   npm run db:migrate
   npm run db:seed
   npm run build
   npm start
   ```

Open [localhost:3000](http://localhost:3000). Sign up, log in, hold seats and choose **Pay now**. Find confirmed bookings under **My Tickets** in the account menu. To use two independent accounts at once, open separate browser profiles or a normal and a private window. Tabs in a single profile share the same session.

For hot reload, run `npm run dev` with Express on port 3000 and Vite on port 5173. Vite proxies `/api` to Express. For HTTP development leave `NODE_ENV` at `development`.

### Neon and migrations

The server reads the root `.env` if present, otherwise `.env.local`. Shell variables take precedence. Credentials and the `.neon` link are gitignored. Keep secrets out of the browser bundle and avoid `VITE_` prefixes for server configuration.

- Keep the [pooled and direct Neon URLs](https://neon.com/docs/connect/connection-pooling) on the same project, branch and database. Runtime queries use `DATABASE_URL` through a `pg` pool. The migration CLI prefers `DATABASE_URL_UNPOOLED`. If the shell overrides `DATABASE_URL`, it also needs to supply the matching direct URL to use a separate migration connection. Otherwise the CLI uses the shell's single URL.
- `npm run db:migrate` applies pending numbered SQL files in one transaction with a migration lock and records them in `schema_migrations`. Run it before starting this version. For a Phase 1 upgrade, stop old writers first to prevent further anonymous bookings and avoid incompatible writes during the transition.
- [002_accounts.sql](server/migrations/002_accounts.sql) adds users, sessions and ownership foreign keys. Each pre-account owner gets an archived record with its original ID and no credentials. Existing sales remain sold. Historical bookings and replay records stay with their original owner. No customer can sign up to claim them.
- `npm run db:seed` and server startup insert missing seats using `ON CONFLICT (id) DO NOTHING`. Neither clears sales or other existing state. The application has no public reset.
- If a local resolver blocks Neon DNS, `NEON_DNS_SERVERS` optionally provides a comma-separated list of trusted DNS resolver IPs for IPv4 lookups on `*.neon.tech`. TLS still verifies the original hostname. Stop idle local servers when finished because the cleanup timer queries the database periodically.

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
| `SWEEP_INTERVAL_SECONDS` | 5 | Cleanup interval for expired holds and sessions |
| `RATE_LIMIT_WINDOW_SECONDS` | 10 | Rate limiter window |
| `RATE_LIMIT_READ_MAX`, `RATE_LIMIT_WRITE_MAX` | 120, 20 | Read and write requests per user and IP per window |
| `NODE_ENV` | Development if unset | Set to `production` on the HTTPS service |
| `SESSION_SECRET` | Random per process in development | Stable random secret of at least 32 bytes required in production for CSRF tokens |
| `SESSION_TTL_SECONDS` | 604800 | Fixed session lifetime in seconds (seven days) |
| `AUTH_RATE_LIMIT_MAX` | 12 | Combined signup and login attempts per IP per minute |
| `TRUST_PROXY_HOPS` | 0 | Trusted reverse proxy count. Direct connections ignore forwarded IPs. |

Generate a private session secret once and save it in the host's secret store.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

## Accounts and API

- `GET /api/auth/me` returns `{ user, csrfToken }`. A guest has `user: null` and a guest cookie. Keep the cookie and send the token as `X-CSRF-Token` on every POST and DELETE.
- `POST /api/auth/signup` accepts `fullName`, `email` and a 15–128 character `password`. It creates a customer and returns `201`. Passwords are hashed with Argon2id. Email uniqueness is case-insensitive after trimming and lowercasing.
- `POST /api/auth/login` accepts `email` and `password`. Use the new session cookie and CSRF token it returns. `POST /api/auth/logout` revokes that session. Cookies are HttpOnly and SameSite=Lax. Production uses a Secure host-only cookie and requires HTTPS.
- The current user comes from the server session. Only the owner can pay, cancel or retrieve their tickets. All hold mutations also require `Idempotency-Key`. [API reference and errors](ARCHITECTURE.md#c-api-list) includes request and response examples.

### Admin access

Public signup always creates a customer. To promote an existing customer, first verify the person's identity and the exact account UUID independently. Email possession is not verified by the application. A trusted operator with database access can check the target in a private SQL console.

```sql
SELECT id, full_name, email, role FROM users WHERE NOT archived
```

Run the following command against the intended database with the verified UUID.

```sh
npm run admin:promote -- <verified-account-uuid>
```

The command excludes archived users and revokes existing sessions for the promoted account. Log in again to access `GET /api/metrics`. Admin access does not bypass booking ownership. There is no admin dashboard in this phase.

## How it works

### Holds and double booking

A seat moves from `AVAILABLE` to `HELD` to `SOLD`. Cancellation or expiry returns an unpaid seat to inventory. For example, if two users request A1+A2 and A2+A3, both transactions need A2. PostgreSQL lets one lock it first. The other waits, checks the updated row, then returns `409 SEAT_TAKEN` without changing the other seat.

First, Express locks the customer's PostgreSQL row. Even two sessions requesting disjoint seats for the same account must take turns. A live hold blocks a second one until payment, cancellation or expiry. Every hold locks the full requested set with `SELECT ... ORDER BY row_label, number FOR UPDATE` and validates availability before making changes. Consistent lock ordering prevents opposing requests from acquiring the same seats in reverse order. Payment locks the hold and its seats, verifies ownership and expiry, and writes one booking per seat. `UNIQUE (seat_id)` on `bookings` is the final database safeguard. See the [transaction details](ARCHITECTURE.md#g-transaction-order-and-expiry).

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

The API checks IP limits before session lookup and applies independent account limits after authentication. A blocked request returns `429` with `Retry-After`. Public `GET /api/stats` gives aggregate inventory, revenue and integrity status. Admins can see integrity details and metrics including p50/p99 latency, booking conflicts, SSE clients and oversell count.

## Testing

Use a local, disposable PostgreSQL database. All three runners require `TEST_DATABASE_URL`, a loopback hostname and a distinct database name ending in `_test`. They override both connection URLs, create a random schema, restrict the search path, migrate, seed and drop only that schema after testing. No separately running app is necessary. Never point tests at Neon.

Install Chrome, Edge or Playwright Chromium. If needed, run `npx playwright install chromium`. From the root, `npm test` runs all of the following in sequence.

| Command | Coverage |
|---|---|
| `npm run test:concurrency` | 19 authenticated PostgreSQL integration tests, including the original 11 booking tests |
| `npm run test:production` | Required secret, Secure cookie flags, disabled reset and auth rate limiting on a local server in production mode |
| `npm run build` | Production Vite bundle |
| `npm run test:browser` | Playwright runs the built UI in two browser contexts at desktop and mobile widths, checks guest selection, signup, login, holds, payment, private tickets, reload and cross-tab logout |

The concurrency harness enables reset only inside its isolated test schema. It requires a signed-in admin and CSRF. Leave `ENABLE_TEST_RESET` and `TEST_DATABASE_URL` unset on deployed services. The report goes to `docs/concurrency-test-output.txt`. Set `TEST_SEED` to reproduce random seat selections.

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
| 12–15 | Registration, duplicate email races, login failures, session rotation and persistence, logout, expiry, forged identity headers and CSRF |
| 16–17 | Admin promotion and revocation, two customers competing for one seat, private hold details and booking ownership |
| 18–19 | Two sessions for one account competing for 20 disjoint seats, immediate rebooking after expiry and migration of historical records |

## Design note for 50,000 seats and 500,000 users in ten minutes

1. **Model the peak.** 500,000 arrivals over ten minutes average about 833 per second. Load-test the first minute separately and include repeated reads and contention on the most popular seats.
2. **Limit admission.** Put a waiting room ahead of the API. Admit users at a rate the database can sustain and cap connections across application pools. Measure conflicts, queue depth and p99 latency.
3. **Reduce read traffic.** Distribute compact per-section availability maps through a shared cache. Publish changes after commit and let reconnecting clients retrieve a fresh snapshot. Test cache invalidation and SSE delivery across processes before increasing the instance count.
4. **Keep reservations atomic.** Partition inventory by show. Keep each multi-seat reservation on one database, take row locks in a stable order and scope the unique booking constraint to the show and seat.
5. **Make cleanup incremental.** Use the hold expiry index and bounded batches of expired rows with `SKIP LOCKED`. Every read and write still checks the deadline.
6. **Separate real payments.** Persist an intent, contact the provider outside the database transaction and finalize from an idempotent confirmation. Recheck ownership and expiry before committing, and reconcile or refund a late charge when seats are gone.

## Deploy to Render

[render.yaml](render.yaml) uses a single Node 22 web service with an existing PostgreSQL database. Before releasing this version, review which Neon branch will receive migration 002 and stop the previous application.

1. Provide the pooled `DATABASE_URL` and direct `DATABASE_URL_UNPOOLED` as private service variables. The [Render Blueprint](https://render.com/docs/blueprint-spec) generates `SESSION_SECRET`. Verify the secret on existing services and keep it stable across restarts.
2. Use HTTPS and `NODE_ENV=production`. Configure `TRUST_PROXY_HOPS` for the actual [Express proxy chain](https://expressjs.com/en/guide/behind-proxies.html). Use `1` only if every request passes through one trusted proxy that sets the client address. An incorrect value can let clients spoof IPs or group all visitors under one limit.
3. Remote PostgreSQL connections verify certificates and hostnames, including for `sslmode=require`. For a private CA, mount the provider's PEM bundle and set `DATABASE_SSL_CA`. Only loopback hosts allow `sslmode=disable`.
4. Build with `npm ci --include=dev && npm run build`. Startup runs `npm run db:migrate && npm start`. Verify `GET /api/health` reports 500 seats and test login over HTTPS.

PostgreSQL persists state across releases. The seat cache, SSE broadcasts, rate limits, counters and sweeper are process-local. Keep one Express instance until cross-instance coordination has been implemented and tested. Payments remain simulated.

## Project structure

| Location | Responsibility |
|---|---|
| `server/config.js`, `server/db.js` | Environment, TLS, pool, clock and transactions |
| `server/migrate.js`, `server/migrations/`, `server/seed.js` | Versioned schema and seat catalog |
| `server/index.js`, `server/middleware/` | App startup, session verification, authorization, CSRF and limits |
| `server/routes/`, `server/services/` | Accounts, booking transactions, cache, event stream and metrics |
| `client/src/` | React session handling, authentication forms, seat finder, countdown and tickets |
| `scripts/promote-admin.js` | Operator-only role change |
| `scripts/*test*.js` | Isolated database, authenticated HTTP clients, integration and browser tests |
