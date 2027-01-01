# Encore — Concert Booking Platform

Encore is a portfolio ticketing app built with React, Vite, JavaScript, Express, Node.js 22 and PostgreSQL. Guests can filter concerts and explore a zoomable seat map. Customers can reserve up to six seats in one live hold per show, try a simulated payment and download a digital pass. Admins manage shows, pricing, venues and inventory.

One Vercel project serves the compiled website and the API under one HTTPS origin. Booking correctness lives in PostgreSQL. See [ARCHITECTURE.md](ARCHITECTURE.md) for transaction order, failure handling, privacy and live updates.

## Run locally

Use Node.js 22 LTS (at least 22.12), npm and PostgreSQL. Install from the repository root. Use a role allowed to create tables in the app database and schemas in the test database.

```sh
createdb -h 127.0.0.1 -U postgres concert
createdb -h 127.0.0.1 -U postgres concert_test
npm ci --include=dev --include=optional
```

For a fresh checkout copy [.env.example](.env.example) to `.env`. Fill in local usernames and URL-encoded passwords. The CLI and conventional server read the root `.env` first, otherwise `.env.local`. Shell variables take precedence. Keep existing private files intact. Override both connection URLs together when switching targets.

```sh
npm run db:migrate
npm run db:seed
npm run build
npm start
```

Open [localhost:3000](http://localhost:3000). For hot reload use `npm run dev` with Vite on port 5173 proxying `/api` to port 3000. Conventional startup checks the schema, inserts missing catalog entries and starts the optional sweeper and SSE support. The function only handles requests.

## Deploy one project on Vercel Hobby

### Prepare the Neon demo database

1. Select a dedicated Neon Free demo branch and database in the Neon console. Confirm the target before writing. Keep preview data and production data separate. This project does not need Neon Auth, a separate backend host, Redis or a scheduler.
2. Obtain both [Neon connection strings](https://neon.com/docs/connect/connection-pooling) for that exact database. In a private local shell or root environment file set `DATABASE_URL` to the pooled hostname containing `-pooler` and `DATABASE_URL_UNPOOLED` to its direct counterpart. Use verified TLS. Remote connections validate the certificate and hostname even with `sslmode=require`. The optional `DATABASE_SSL_CA` is a path to a trusted provider CA bundle.
3. Stop any old writers during a schema upgrade. Run the following once from a trusted machine with the intended branch selected.

```sh
npm ci --include=dev --include=optional
npm run db:migrate
npm run db:seed
```

The migration CLI uses the direct connection and serializes numbered SQL files in `schema_migrations`. [004_rate_limits.sql](server/migrations/004_rate_limits.sql) adds shared request counters. Existing shows and purchases survive. The seed inserts missing catalog entries and leaves existing rows in place. Repeating either command is safe. Seeded show dates are relative to their initial creation. Use the dashboard to update old schedules when needed.

### Dashboard settings

Import the repository once. Keep the root at the repository top level. The [root configuration](vercel.json) supplies the commands, static output and routing.

| Setting | Value |
|---|---|
| Framework Preset | Other |
| Root Directory | `.` (repository root) |
| Node.js Version | `22.x` |
| Install Command | `npm ci --include=dev --include=optional` |
| Build Command | `npm run build` |
| Output Directory | `client/dist` |
| Functions | Node.js, Fluid compute enabled, one region close to the Neon primary |
| System Environment Variables | Enable automatic exposure so the function can identify Vercel ingress |
| Start Command / Cron | None |

There is no API base URL to set. Keep [api/handler.js](api/handler.js) in the same project as the frontend. All browser requests use relative URLs. Vercel serves static assets first, routes `/api` and its descendants to Express and sends page refreshes to `index.html`. API failures stay JSON. Never add migrations or seeding to install, build or function startup.

### Environment variables

Set private variables in **Project Settings → Environment Variables**. Use the Production scope for the demo. For Preview, use a separate migrated demo branch and secret, or leave database access unconfigured. A preview with a production URL could mutate production through ordinary API calls. No secret should have a `VITE_` prefix.

| Variable | Value |
|---|---|
| `DATABASE_URL` | Required pooled Neon URL |
| `SESSION_SECRET` | Required stable random secret, at least 32 bytes. Use the same value for all instances in one environment. |
| `NODE_ENV` | Production runtime uses `production`. Leave Vercel's production build defaults in place. |
| `PG_POOL_MAX` | Optional, defaults to 4 per function instance, capped at 10 |
| `HOLD_TTL_SECONDS` | Set `120` for a two-minute demo. Code default is 300. |
| `MAX_SEATS_PER_HOLD` | `6` to match the UI |
| `SESSION_TTL_SECONDS` | `604800` (seven days) |
| `AUTH_RATE_LIMIT_MAX` | `12` combined signup/login attempts per IP per minute |
| `RATE_LIMIT_WINDOW_SECONDS`, `RATE_LIMIT_READ_MAX`, `RATE_LIMIT_WRITE_MAX` | `10`, `120`, `20` for separate IP and signed-in account budgets |

Keep `DATABASE_URL_UNPOOLED` in the trusted migration environment only. Omit `TEST_DATABASE_URL`, `ENABLE_TEST_RESET`, `TRUST_PROXY_HOPS` and `DEBUG` from Vercel. Generate the session secret privately and store it only in the secret manager.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Review the target and deploy manually when ready. After the first approved release, verify `/api/health`, `/api/concerts`, a concert page refresh, signup and login, a hold and release, and a ticket download on the intended demo database. Confirm a missing API path returns a JSON 404. Login on the deployed runtime is the final check for the Linux Argon2 binding. Do not run the stress suite against that URL.

## Seeded Catalog

`npm run db:seed` (and conventional server startup) idempotently seeds **6 fictional concerts**, **6 venues**, **7 shows**, and **1,220 seats** with original `960×540` editorial SVG posters in `client/public/posters/`.

| Concert | Artist | Genre | Venue & City | Shows / Seats |
|---|---|---|---|---|
| Aurora Pulse: Live in Concert | The Neon Meridian | Electronic | Indira Dome Arena, Mumbai | 1 show (`show_default`), 500 seats (`10×50`) |
| Monsoon Ragas | Ananya Rao Collective | Classical Fusion | Chowdiah Symphony Hall, Bengaluru | 2 shows, 160 seats each (`8×20`) |
| Velvet Riot World Tour | Static Harbour | Indie Rock | Siri Fort Auditorium, New Delhi | 1 show, 96 seats (`6×16`) |
| Midnight Brass Sessions | The Deccan Quartet | Jazz | Shilpakala Atrium, Hyderabad | 1 show, 84 seats (`6×14`) |
| Desi Frequency Night | Karan Verma & The Bassline | Hip-Hop | Salt Lake Amphitheatre, Kolkata | 1 show, 160 seats (`8×20`) |
| Starlight Acoustic Evening | Meera Krishnan | Pop | Kalakshetra Courtyard, Chennai | 1 show, 60 seats (`5×12`) |

## Admin setup

Signup creates a customer. Independently verify the account owner before granting access. Email ownership is not verified by the app. In a private SQL console, identify the exact ID.

```sql
SELECT id, full_name, email, role FROM users WHERE NOT archived
```

Run `npm run admin:promote -- <verified-account-uuid>` against the intended database. Promotion revokes existing sessions. Log in again to access `/admin`. Admins cannot pay another user's hold.

## Testing

Use a separate local `TEST_DATABASE_URL` on loopback, with a distinct database name ending in `_test`. The runners create a random schema, isolate the search path, migrate, seed and drop only that schema. Never target a hosted database. Install Chrome, Edge or run `npx playwright install chromium`.

```sh
npm test
```

| Command | Verification |
|---|---|
| `npm run test:concurrency` | Original 26 tests including 200 contenders, 500 reads, overlaps, price changes, SSE, transaction rollback and restart |
| `npm run test:production` | Secret required, secure cookies, role checks, authentication limits and no reset |
| `npm run test:serverless` | Independent Node processes with a shared local database, timing, cross-process checkout retries, role enforcement and expiry while both processes are stopped |
| `npm run build` | Vite production build |
| `npm run test:browser` | Playwright in both SSE and polling modes, desktop and mobile, direct refreshes, signup/login, checkout, downloads, logout and admin tools |

The stress runners raise read/write caps to exercise booking contention. Separate tests check real throttling. The timing output describes local HTTP bursts including queueing, with no simulated internet delay. It does not establish cloud capacity.

For an already linked checkout, `vercel build --prod` produces a local [Build Output](https://vercel.com/docs/cli/build). Inspect the generated Node 22 function, routes and static directory. Use a clean worktree and a compatible Linux environment to verify production native dependencies. The `prebuild` check hashes and verifies a disposable sample on the build host. A missing or broken Argon2id binding stops the build before Vite runs. Building does not require a database connection.

### Local measurements

A run on Windows with Node 22.13.0, PostgreSQL 18.4 and two independent Node processes sharing one disposable schema produced these client-side measurements. Each burst starts all requests together. Throughput includes expected conflicts and replays.

| Burst | HTTP outcomes | Elapsed | Requests/s | p50 | p95 |
|---|---|---:|---:|---:|---:|
| 200 attempts for the same seat | 1 created, 199 conflicts | 1,883 ms | 106.2 | 1,349 ms | 1,769 ms |
| 20 checkouts with the same key | 20 successful responses, 1 booking, 19 replays | 112 ms | 178.9 | 92 ms | 108 ms |
| 500 full map reads | 500 successful, identical ETags | 4,349 ms | 115.0 | 2,661 ms | 3,627 ms |

The rollback check deliberately triggers a PostgreSQL check violation (`23514`) and expects an HTTP 500. Both seats remain available. No unexpected failures occurred in these bursts. Repeat with `npm run test:serverless` to measure a different machine.

## Operating limits

Use this as a personal, non-commercial [Hobby portfolio demo](https://vercel.com/docs/plans/hobby). Payments are simulated. The function scales independently of the database. Each warm instance has its own bounded pool. Polling, database writes for rate limits and large seat maps consume compute and transfer. Watch both providers' usage and allow for cold starts and Neon wake-up delays. Request latency metrics are per process. Seat inventory, roles, sessions, rate limits, receipts and sales are shared in PostgreSQL.
