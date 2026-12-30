# Concert Seat Booking — Architecture

## a) Overview

One Express process serves the React application and the API on the same origin. The browser can browse 500 seats, subscribe to live updates and ask for adjacent seats without signing in. A PostgreSQL session identifies the customer for a reservation, mock payment, cancellation or ticket lookup. One customer can hold up to six seats together in a single live hold for this concert.

### Identity and trust boundaries

1. On load, React calls `GET /api/auth/me`. A new visitor gets a random guest cookie and a CSRF token. No guest row is needed. Only a live session joined to a non-archived account can set `req.user` and `req.userId`. Request headers, URL parameters and submitted IDs cannot select the account.
2. Signup trims the name, trims and lowercases the email and validates the fields on the server. The unique email constraint resolves concurrent signups. The server hashes passwords with Argon2id using 19 MiB, two iterations and one lane following [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). Only the database assigns the initial customer role.
3. Login checks the password before opening a transaction. It rechecks the account under a row lock, removes the presented session, then inserts a new one. The cookie contains a random 256-bit bearer token with a type prefix. PostgreSQL receives only its SHA-256 digest. Failed logins give the same response for an unknown email and an incorrect password.
4. Both cookie types use `HttpOnly`, `SameSite=Lax` and `Path=/`. Production uses a host-only `__Host-concert` cookie with `Secure` over HTTPS. Local HTTP uses `concert`. Sessions have a fixed seven-day lifetime by default. PostgreSQL checks the deadline on every session lookup. The sweeper deletes expired rows later. Logout revokes the current token and expires the cookie.
5. Every state-changing route verifies `X-CSRF-Token` against an HMAC of the current cookie using `SESSION_SECRET`, with a constant-time comparison. Cross-site fetches are rejected. Login rotates both tokens. See [OWASP CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).
6. The UI holds the user and CSRF value in memory. A session change remounts the booking view, dropping receipts, tickets and hold details. Same-origin tabs signal changes through `BroadcastChannel` without sending credentials. Visible tabs recheck on focus changes and every 30 seconds. Independent browser contexts have separate cookies.
7. The server limits traffic per IP before looking up a session and separately per verified account. Signup and login also share a stricter IP budget. The trusted proxy count controls which address Express sees. Only a trusted operator can promote a verified UUID with the [admin command](README.md#admin-access). Promotion revokes all sessions for that account in the same transaction.

## b) Seat state machine

- **Available to held.** Every requested seat must be available when its lock is acquired. A conflicting request leaves the full set unchanged.
- **Held to sold.** Only the owner can pay before the deadline. A sale is terminal.
- **Held to available.** The owner may cancel. Unpaid seats also become available at the PostgreSQL deadline, even before cleanup runs.

```mermaid
stateDiagram-v2
    [*] --> AVAILABLE
    AVAILABLE --> HELD: "Create hold (all-or-nothing)"
    HELD --> SOLD: "Owner pays before expiry"
    HELD --> AVAILABLE: "Hold cancelled (DELETE) or expired"
    SOLD --> [*]
```

## c) API list

The API uses JSON except for the event stream and empty responses. All POST and DELETE requests require the browser cookie and the matching `X-CSRF-Token`. Hold, payment and release also require a fresh `Idempotency-Key` per intended operation. Keep that key on a network retry.

| Method | Path | Access | Result |
|---|---|---|---|
| GET | `/api/auth/me` | Public | Current user or null and a CSRF token |
| POST | `/api/auth/signup` | Public | New customer |
| POST | `/api/auth/login` | Public | Rotated session and CSRF token |
| POST | `/api/auth/logout` | Signed in | Revoke this session |
| GET | `/api/health` | Public | Liveness and seat count |
| GET | `/api/events` | Public | SSE version changes and heartbeat |
| GET | `/api/seats` | Public | Seat map with caller-specific ownership and ETag |
| GET | `/api/seats/suggest` | Public | Best adjacent seats for `count=1..6` |
| POST | `/api/holds` | Signed in | Reserve all requested seats or none |
| POST | `/api/holds/:id/pay` | Owner | Mock payment and receipt |
| DELETE | `/api/holds/:id` | Owner | Release a hold |
| GET | `/api/bookings/mine` | Signed in | This account's paid bookings grouped by hold |
| GET | `/api/stats` | Public | Aggregate counts and integrity status, violation details limited to admins |
| GET | `/api/metrics` | Admin | Request counts, latency, SSE clients and oversell count |

### Account requests

`GET /api/auth/me` returns `200` with `{"user":null,"csrfToken":"..."}` for a guest. The browser sends the cookie automatically on same-origin requests. Use the returned token in the header, including for signup and login.

| Operation | JSON body | Success |
|---|---|---|
| Signup | `fullName` (1–100 characters), `email` (up to 254), `password` (15–128) | `201` with `{ user }`. Log in separately. |
| Login | `email`, `password` | `200` with `{ user, csrfToken }` and a new cookie |
| Logout | `{}` | `204` with an expired cookie. Fetch `/me` again to start a guest session. |

The public account object contains only `id`, `fullName`, `email` and `role`. Signed-in `GET /api/auth/me` returns that object and the current CSRF token. All these responses carry `Cache-Control: no-store`.

### `GET /api/health`

Liveness check for the API server.

- No headers required.
- **Success response (`200 OK`)**
  ```json
  {
    "ok": true,
    "service": "seat-booking",
    "time": "2026-12-09T07:25:05.000Z",
    "seats": 500,
    "dbPath": "postgresql",
    "holdTtlSeconds": 300
  }
  ```
- **Error codes**
  - `500 INTERNAL_ERROR`

---

### `GET /api/seats`

Returns all 500 seats and their current effective status (`AVAILABLE`, `HELD`, or `SOLD`). Expired holds are reported as `AVAILABLE` based on server time. The shared seat map is cached in memory per monotonic state `version` and invalidated no later than the earliest active hold's `expires_at`. Each projection has its own `ETag` and supports `If-None-Match`. Only the owner receives `mine: true`, `holdId` and `expiresAt`. Responses specify `Vary: Cookie` and `private, no-store`.

- Send `If-None-Match` to check an earlier ETag.
- **Success response (`200 OK` or `304 Not Modified`)**
  ```json
  {
    "serverTime": 1765267200000,
    "seats": [
      {
        "id": "A1",
        "row": "A",
        "number": 1,
        "pricePaise": 500000,
        "status": "AVAILABLE",
        "mine": false
      }
    ]
  }
  ```
- **Error codes**
  - `429 RATE_LIMITED`
  - `500 INTERNAL_ERROR`

---

### `GET /api/seats/suggest?count=N`

Finds the best block of `N` (`1..MAX_SEATS_PER_HOLD`) adjacent `AVAILABLE` seats in a single row, ranked closest to the middle row and row center.

- No headers required.
- **Success response (`200 OK`)**
  ```json
  {
    "seatIds": ["E24", "E25", "E26"],
    "row": "E",
    "totalPaise": 900000
  }
  ```
- **Error codes**
  - `400 VALIDATION_ERROR` (invalid `count`)
  - `404 NOT_FOUND` (no `N` adjacent available seats)
  - `429 RATE_LIMITED`
  - `500 INTERNAL_ERROR`

---

### `GET /api/events`

Server-Sent Events stream (`text/event-stream`). Emits `data: {"type":"seats-changed","version":N}` whenever a hold, pay, release, or sweep mutates seat state, plus `: heartbeat` comments every 25 seconds.

---

### `POST /api/holds`

Atomically holds 1 to `MAX_SEATS_PER_HOLD` seats for the requesting user until `expiresAt` (`now + HOLD_TTL_SECONDS`).

- **Headers**
  - A valid session cookie and `X-CSRF-Token`
  - An `Idempotency-Key` for this operation
- **Request body**
  ```json
  {
    "seatIds": ["A1", "A2"]
  }
  ```
- **Success response (`201 Created`)**
  ```json
  {
    "holdId": "hold_abc123",
    "seatIds": ["A1", "A2"],
    "totalPaise": 1000000,
    "expiresAt": 1765267500000,
    "serverTime": 1765267200000
  }
  ```
- **Error codes**
  - `400 VALIDATION_ERROR` (empty `seatIds`, duplicate seat IDs, exceeds `MAX_SEATS_PER_HOLD`, malformed seat IDs, or invalid JSON)
  - `401 AUTH_REQUIRED`
  - `403 INVALID_CSRF`
  - `400 MISSING_IDEMPOTENCY_KEY`
  - `404 NOT_FOUND` (one or more seat IDs do not exist)
  - `409 ACTIVE_HOLD_EXISTS` (a different hold is still live)
  - `409 SEAT_TAKEN` (at least one requested seat is currently `HELD` with an active hold or `SOLD`)
  - `422 IDEMPOTENCY_KEY_REUSED`
  - `500 INTERNAL_ERROR`

---

### `POST /api/holds/:id/pay`

Runs mock payment for an active hold owned by the caller and converts its seats into permanent bookings (`SOLD`).

- **Headers**
  - A valid session cookie and `X-CSRF-Token`
  - An `Idempotency-Key` for this operation
- Use `{}` for success or the following payload to decline.
  ```json
  {
    "simulate": "fail"
  }
  ```
- **Success response (`200 OK`)**
  ```json
  {
    "holdId": "hold_abc123",
    "bookingIds": ["bkg_1", "bkg_2"],
    "seatIds": ["A1", "A2"],
    "totalPaise": 1000000,
    "paymentReference": "pay_..."
  }
  ```
- **Error codes**
  - `400 VALIDATION_ERROR`
  - `401 AUTH_REQUIRED`
  - `403 INVALID_CSRF`
  - `400 MISSING_IDEMPOTENCY_KEY`
  - `402 PAYMENT_FAILED`
  - `403 NOT_HOLD_OWNER`
  - `404 NOT_FOUND` (hold `:id` does not exist)
  - `409 HOLD_ALREADY_PAID`
  - `410 HOLD_EXPIRED`
  - `422 IDEMPOTENCY_KEY_REUSED`
  - `500 INTERNAL_ERROR`

---

### `DELETE /api/holds/:id`

Releases an active hold owned by the caller so its seats immediately return to `AVAILABLE`.

- **Headers**
  - A valid session cookie and `X-CSRF-Token`
  - An `Idempotency-Key` for this operation
- **Success response (`200 OK`)**
  ```json
  {
    "status": "CANCELLED",
    "holdId": "hold_abc123"
  }
  ```
- **Error codes**
  - `401 AUTH_REQUIRED`
  - `403 INVALID_CSRF`
  - `400 MISSING_IDEMPOTENCY_KEY`
  - `403 NOT_HOLD_OWNER`
  - `404 NOT_FOUND` (hold `:id` does not exist)
  - `409 HOLD_ALREADY_PAID`
  - `422 IDEMPOTENCY_KEY_REUSED`
  - `500 INTERNAL_ERROR`

---

### `GET /api/bookings/mine`

Returns confirmed bookings for the signed-in account, grouped by hold. The server filters on the session owner.

- **Success response (`200 OK`)**
  ```json
  {
    "bookings": [
      {
        "holdId": "hold_abc123",
        "seatIds": ["A1", "A2"],
        "seats": [
          { "id": "A1", "row": "A", "number": 1, "pricePaise": 500000 },
          { "id": "A2", "row": "A", "number": 2, "pricePaise": 500000 }
        ],
        "totalPaise": 1000000,
        "paymentReference": "pay_...",
        "createdAt": 1765267200000
      }
    ]
  }
  ```
- **Error codes**
  - `401 AUTH_REQUIRED`
  - `429 RATE_LIMITED`
  - `500 INTERNAL_ERROR`

---

### `GET /api/stats`

Returns aggregate seat/hold/booking counts and an integrity check confirming invariants hold (for example, `available + held + sold === 500` and no seat has multiple bookings).

- No headers required.
- **Success response (`200 OK`)**
  ```json
  {
    "ok": true,
    "serverTime": 1765267200000,
    "seats": { "total": 500, "available": 498, "held": 2, "sold": 0 },
    "holds": { "active": 1, "paid": 0, "cancelled": 0, "expired": 0 },
    "bookings": { "count": 0, "revenuePaise": 0 },
    "violations": []
  }
  ```
- **Error codes**
  - `429 RATE_LIMITED`
  - `500 INTERNAL_ERROR`

---

### `GET /api/metrics`

Requires a signed-in admin. Returns in-memory observability counters (requests by status class, hold attempts and 409 conflicts, 410 expired pay attempts, rolling 5-minute p50/p99 latency for hold and pay, active SSE client count, and `oversell` derived from the DB integrity check).

- **Error codes**
  - `401 AUTH_REQUIRED`
  - `403 ADMIN_REQUIRED`
  - `429 RATE_LIMITED`
  - `500 INTERNAL_ERROR`

## d) Error codes

Errors use this JSON envelope. Some booking conflicts include an additional `details` object.

```json
{
  "error": {
    "code": "...",
    "message": "..."
  }
}
```

| HTTP | Code | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Bad input (empty seat list, too many seats, malformed ids) |
| 400 | `MISSING_IDEMPOTENCY_KEY` | Required header absent on a booking mutation |
| 401 | `AUTH_REQUIRED` | The session is missing, expired or revoked |
| 401 | `INVALID_CREDENTIALS` | Email or password is incorrect |
| 402 | `PAYMENT_FAILED` | Mock payment declined |
| 403 | `INVALID_CSRF` | Missing, cross-site or mismatched request token |
| 403 | `ADMIN_REQUIRED` | Insufficient permissions |
| 403 | `NOT_HOLD_OWNER` | Hold belongs to another user |
| 404 | `NOT_FOUND` | Unknown route, seat, or hold |
| 409 | `EMAIL_TAKEN` | The normalized address is already registered |
| 409 | `ACTIVE_HOLD_EXISTS` | Another live hold belongs to the caller |
| 409 | `SEAT_TAKEN` | At least one requested seat is not available |
| 409 | `HOLD_ALREADY_PAID` | Hold was already paid |
| 410 | `HOLD_EXPIRED` | Hold expired (server-time check) |
| 422 | `IDEMPOTENCY_KEY_REUSED` | Same key sent with a different request body |
| 429 | `RATE_LIMITED` | IP, account or authentication request limit exceeded (`Retry-After` header set) |
| 500 | `INTERNAL_ERROR` | Unexpected failure |

## e) Idempotency rules

- The primary key is `(user_id, key)`. A SHA-256 digest covers user, method, path and the canonical JSON payload. Object keys and seat IDs are sorted. A different target or payload on a used key returns `422 IDEMPOTENCY_KEY_REUSED`.
- A transaction takes a PostgreSQL advisory lock derived from the user and key **before** lookup. Ordinary row locking cannot lock a key that has no row yet. A second request waits and then performs a fresh lookup at `READ COMMITTED`. A hash collision would serialize unrelated requests, which still look up distinct primary keys.
- The handler stores its response in the same transaction as the booking changes. A retry receives the saved status and JSON with `Idempotent-Replay: true`. This includes deterministic business errors such as 402 and 409. Validation errors and unexpected failures roll back.
- The local payment mock generates a reference or declines. Only a successful payment changes the hold to `PAID`. A real provider call must run outside the transaction and requires a separate intent and confirmation flow.

## f) PostgreSQL data model

[001_booking.sql](server/migrations/001_booking.sql) defines the five booking tables. [002_accounts.sql](server/migrations/002_accounts.sql) adds accounts, sessions and user foreign keys. The migration runner tracks applied files in `schema_migrations`.

| Table | Role and integrity rules |
|---|---|
| `users` | UUID text for new accounts, full name, normalized unique email, Argon2id hash, role, archive flag and creation/update timestamps. |
| `sessions` | Token digest primary key, user foreign key with cascading delete, creation time and expiry. Indexes support revocation by user and expiry cleanup. |
| `seats` | Unique ID and row/number, positive price in paise, checked status, current hold foreign key and copied hold deadline. Only a held seat carries a deadline. Sold seats retain their hold ID. |
| `holds` | User, total in paise, creation time, deadline, payment reference and checked status of ACTIVE, PAID, EXPIRED or RELEASED. The API calls a released hold CANCELLED. |
| `hold_seats` | Historical membership with primary key `(hold_id, seat_id)` and foreign keys to both entities. Membership can outlive a hold. |
| `bookings` | One row per paid seat, with purchase price, user and creation time. Foreign keys link the seat, hold and membership. `UNIQUE (seat_id)` rules out a second sale. |
| `idempotency_keys` | User and key, request digest, original JSON response, HTTP status and creation time. |

The second migration creates an archived, credential-free account for each distinct pre-account owner in `holds`, `bookings` and `idempotency_keys`. Their original IDs, sales, hold deadlines and replay rows survive. Signup generates a new UUID. Archived owners cannot log in or receive admin access. The foreign keys prevent orphan records.

An index on `(user_id, expires_at)` for ACTIVE holds supports the one-hold check. Other indexes cover seat status, seat hold ID, hold status plus deadline and bookings by user. Prices and totals are PostgreSQL integers in paise. Account and session dates use `TIMESTAMPTZ`. Booking timestamps are `BIGINT` epoch milliseconds. The pool converts 64-bit integer results, including counts and revenue, to JavaScript numbers after checking the safe integer range.

## g) Transaction order and expiry

[server/db.js](server/db.js) checks out one [pg client per transaction](https://node-postgres.com/features/transactions), commits on success, rolls back exceptions and releases the connection in a finally block. Ordinary writes share a transaction advisory lock. Only the isolated test reset needs the exclusive lock. The server registers `POST /api/reset` only when `NODE_ENV=test`, `ENABLE_TEST_RESET=true`, both app and test URLs match one loopback database ending in `_test`, and the generated test search path is present. It requires an admin session and CSRF. The production route is absent.

1. **Hold creation** first locks the verified user's row with `FOR NO KEY UPDATE`. This serializes even disjoint requests from different sessions of one account. Other accounts can proceed independently. The transaction then locks the requested seats in row and number order with `FOR UPDATE`. When a competing request commits first, the waiting transaction checks the updated rows. It rejects missing, sold or live-held seats before creating any hold. A fresh statement checks for any ACTIVE hold for the same user with `expires_at` greater than the sampled database time. If one exists, it returns `409 ACTIVE_HOLD_EXISTS`. This allows immediate rebooking after expiry without waiting for a cleanup job. Otherwise it writes the hold, membership and matching seat deadlines together. A retry with the original idempotency key already returned at the lookup step.
2. **Payment and release** lock the hold first, check ownership and status, then lock membership seats in the same venue order. Payment samples `clock_timestamp()` after the wait, checks the deadline and current ownership, and commits the bookings, sold seats, payment reference and response together. A second payment sees PAID. Cancellation clears only seats still held by that hold.
3. **Expiry** takes effect at `expires_at <= now`. Reclaiming one expired seat leaves its former hold's other seats alone. This avoids taking extra locks out of order. The sweeper locks expired holds with `SKIP LOCKED`, locks their current seats in venue order and clears only matching HELD rows. A stale payment, cancellation or sweep cannot release a replacement hold.
4. **Reads** use a shared seat map. Guests and accounts without a live hold reuse a single public projection. The cache keeps up to 16 owner projections per snapshot. Additional owners receive freshly computed results. At load time the database supplies the clock. A monotonic timer bounds cache reuse by the first live deadline. Overlapping reads share a refresh, and an in-flight result is discarded if a commit changed the version. Stats and metrics use a read-only repeatable-read transaction and one clock sample for all checks. The integrity checks exclude expired memberships from live ownership.
5. **Notifications** follow commit. The process advances its version and emits SSE for changes. Replays, failed transactions and declined payments do not publish events. The version, cache, SSE subscribers, rate limits and latency samples are process-local. Use one Express instance until distributed invalidation and delivery have been implemented and tested.

See [PostgreSQL locking](https://www.postgresql.org/docs/current/explicit-locking.html) for row locks and advisory locks, and the [README](README.md) for local setup and deployment.
