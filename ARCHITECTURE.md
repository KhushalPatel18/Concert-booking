# Concert Seat Booking — Architecture

## a) Overview

This system manages ticket sales for a 500-seat concert venue (10 rows x 50 seats) under high concurrency. When a show goes on sale, users select seats and place a short-lived hold while completing payment, and unpaid holds automatically expire so seats return to sale. Every hold and payment executes atomically against the PostgreSQL clock and database constraints so a seat can never be sold twice. Idempotency keys ensure safe client retries without duplicate holds or charges.

## b) Seat state machine

Each seat is in one of three states: `AVAILABLE`, `HELD`, or `SOLD`.

- **`AVAILABLE -> HELD`**: A user creates a hold. Hold creation is atomic and all-or-nothing across every requested seat; if any seat is unavailable, no seats are held.
- **`HELD -> SOLD`**: The hold owner completes payment before the hold expires. `SOLD` is terminal.
- **`HELD -> AVAILABLE`**: The hold owner cancels the hold (`DELETE /api/holds/:id`) or the hold reaches its deadline. Cleanup may happen later.

**Expiry rule:** A `HELD` seat whose hold has expired is treated as `AVAILABLE` immediately, even before the background sweeper runs. Expiry is always evaluated against server time, never client time.

```mermaid
stateDiagram-v2
    [*] --> AVAILABLE
    AVAILABLE --> HELD: "Create hold (all-or-nothing)"
    HELD --> SOLD: "Owner pays before expiry"
    HELD --> AVAILABLE: "Hold cancelled (DELETE) or expired"
    SOLD --> [*]
```

## c) API list

The API uses JSON except for the SSE stream. Hold creation, payment and cancellation require an `X-User-Id` header (`user1`..`user5`) and an `Idempotency-Key`. The demo reset has no authentication and clears persistent data.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` | Liveness check |
| `GET` | `/api/events` | Server-Sent Events stream (`seats-changed` + 25s heartbeat) |
| `GET` | `/api/seats` | Cached seat map with ETag / `If-None-Match` (304) and per-user `mine` |
| `GET` | `/api/seats/suggest` | Suggest `N` best adjacent available seats (`count=1..6`) |
| `POST` | `/api/holds` | Hold up to `MAX_SEATS_PER_HOLD` seats atomically |
| `POST` | `/api/holds/:id/pay` | Pay for a hold (mock payment); creates bookings |
| `DELETE` | `/api/holds/:id` | Release a hold |
| `GET` | `/api/bookings/mine` | Paid bookings for `X-User-Id`, grouped by hold |
| `GET` | `/api/stats` | Counts plus integrity check (`ok: true/false`) |
| `GET` | `/api/metrics` | Request counts, 409/410 counters, 5m p50/p99 latency, SSE count, oversell |
| `POST` | `/api/reset` | Clears all bookings, holds, and idempotency keys, resetting all seats to `AVAILABLE` |

---

### `GET /api/health`

Liveness check for the API server.

- **Headers**: None required
- **Request body**: None
- **Success response (`200 OK`)**:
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
- **Error codes**:
  - `500 INTERNAL_ERROR`

---

### `GET /api/seats`

Returns all 500 seats and their current effective status (`AVAILABLE`, `HELD`, or `SOLD`). Expired holds are reported as `AVAILABLE` based on server time. The shared seat map is cached in memory per monotonic state `version` and invalidated no later than the earliest active hold's `expires_at`; `ETag` and `If-None-Match` (`304 Not Modified`) are supported per `X-User-Id` projection.

- **Headers**: Optional `X-User-Id` (`user1`..`user5`) if displaying user-owned hold indicators; optional `If-None-Match`
- **Request body**: None
- **Success response (`200 OK` or `304 Not Modified`)**:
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
- **Error codes**:
  - `429 RATE_LIMITED`
  - `500 INTERNAL_ERROR`

---

### `GET /api/seats/suggest?count=N`

Finds the best block of `N` (`1..MAX_SEATS_PER_HOLD`) adjacent `AVAILABLE` seats in a single row, ranked closest to the middle row and row center.

- **Headers**: None required
- **Success response (`200 OK`)**:
  ```json
  {
    "seatIds": ["E24", "E25", "E26"],
    "row": "E",
    "totalPaise": 900000
  }
  ```
- **Error codes**:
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

- **Headers**:
  - `X-User-Id`: required (`user1`..`user5`)
  - `Idempotency-Key`: required unique string for this operation
- **Request body**:
  ```json
  {
    "seatIds": ["A1", "A2"]
  }
  ```
- **Success response (`201 Created`)**:
  ```json
  {
    "holdId": "hold_abc123",
    "seatIds": ["A1", "A2"],
    "totalPaise": 1000000,
    "expiresAt": 1765267500000,
    "serverTime": 1765267200000
  }
  ```
- **Error codes**:
  - `400 VALIDATION_ERROR` (empty `seatIds`, duplicate seat IDs, exceeds `MAX_SEATS_PER_HOLD`, malformed seat IDs, or invalid JSON)
  - `400 MISSING_USER`
  - `400 MISSING_IDEMPOTENCY_KEY`
  - `404 NOT_FOUND` (one or more seat IDs do not exist)
  - `409 SEAT_TAKEN` (at least one requested seat is currently `HELD` with an active hold or `SOLD`)
  - `422 IDEMPOTENCY_KEY_REUSED`
  - `500 INTERNAL_ERROR`

---

### `POST /api/holds/:id/pay`

Runs mock payment for an active hold owned by the caller and converts its seats into permanent bookings (`SOLD`).

- **Headers**:
  - `X-User-Id`: required (`user1`..`user5`)
  - `Idempotency-Key`: required unique string for this operation
- **Request body**: Use `{}` for success or the following payload to decline.
  ```json
  {
    "simulate": "fail"
  }
  ```
- **Success response (`200 OK`)**:
  ```json
  {
    "holdId": "hold_abc123",
    "bookingIds": ["bkg_1", "bkg_2"],
    "seatIds": ["A1", "A2"],
    "totalPaise": 1000000,
    "paymentReference": "pay_..."
  }
  ```
- **Error codes**:
  - `400 VALIDATION_ERROR`
  - `400 MISSING_USER`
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

- **Headers**:
  - `X-User-Id`: required (`user1`..`user5`)
  - `Idempotency-Key`: required unique string for this operation
- **Request body**: None
- **Success response (`200 OK`)**:
  ```json
  {
    "status": "CANCELLED",
    "holdId": "hold_abc123"
  }
  ```
- **Error codes**:
  - `400 MISSING_USER`
  - `400 MISSING_IDEMPOTENCY_KEY`
  - `403 NOT_HOLD_OWNER`
  - `404 NOT_FOUND` (hold `:id` does not exist)
  - `409 HOLD_ALREADY_PAID`
  - `422 IDEMPOTENCY_KEY_REUSED`
  - `500 INTERNAL_ERROR`

---

### `GET /api/bookings/mine`

Returns confirmed bookings for the requesting `X-User-Id`, grouped by hold.

- **Headers**: Required `X-User-Id` (`user1`..`user5`)
- **Success response (`200 OK`)**:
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
- **Error codes**:
  - `400 MISSING_USER`
  - `429 RATE_LIMITED`
  - `500 INTERNAL_ERROR`

---

### `GET /api/stats`

Returns aggregate seat/hold/booking counts and an integrity check confirming invariants hold (for example, `available + held + sold === 500` and no seat has multiple bookings).

- **Headers**: None required
- **Request body**: None
- **Success response (`200 OK`)**:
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
- **Error codes**:
  - `429 RATE_LIMITED`
  - `500 INTERNAL_ERROR`

---

### `GET /api/metrics`

Returns in-memory observability counters (requests by status class, hold attempts and 409 conflicts, 410 expired pay attempts, rolling 5-minute p50/p99 latency for hold and pay, active SSE client count, and `oversell` derived from the DB integrity check).

- **Error codes**:
  - `429 RATE_LIMITED`
  - `500 INTERNAL_ERROR`

## d) Error codes

All errors use the following JSON envelope:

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
| 400 | `MISSING_USER` | `X-User-Id` missing or not a valid user |
| 400 | `MISSING_IDEMPOTENCY_KEY` | Required header absent on a mutating request |
| 402 | `PAYMENT_FAILED` | Mock payment declined |
| 403 | `NOT_HOLD_OWNER` | Hold belongs to another user |
| 404 | `NOT_FOUND` | Unknown route, seat, or hold |
| 409 | `SEAT_TAKEN` | At least one requested seat is not available |
| 409 | `HOLD_ALREADY_PAID` | Hold was already paid |
| 410 | `HOLD_EXPIRED` | Hold expired (server-time check) |
| 422 | `IDEMPOTENCY_KEY_REUSED` | Same key sent with a different request body |
| 429 | `RATE_LIMITED` | Per user+IP rate limit exceeded (`Retry-After` header set) |
| 500 | `INTERNAL_ERROR` | Unexpected failure |

## e) Idempotency rules

- The primary key is `(user_id, key)`. A SHA-256 digest covers user, method, path and the canonical JSON payload. Object keys and seat IDs are sorted. A different target or payload on a used key returns `422 IDEMPOTENCY_KEY_REUSED`.
- A transaction takes a PostgreSQL advisory lock derived from the user and key **before** lookup. Ordinary row locking cannot lock a key that has no row yet. A second request waits and then performs a fresh lookup at `READ COMMITTED`. A hash collision would serialize unrelated requests, which still look up distinct primary keys.
- The handler stores its response in the same transaction as the booking changes. A retry receives the saved status and JSON with `Idempotent-Replay: true`. This includes deterministic business errors such as 402 and 409. Validation errors and unexpected failures roll back.
- The local payment mock generates a reference or declines. Only a successful payment changes the hold to `PAID`. A real provider call must run outside the transaction and requires a separate intent and confirmation flow.

## f) PostgreSQL data model

[001_booking.sql](server/migrations/001_booking.sql) defines the five application tables. The migration runner tracks applied files in `schema_migrations`.

| Table | Role and integrity rules |
|---|---|
| `seats` | Unique ID and row/number, positive price in paise, checked status, current hold foreign key and copied hold deadline. Only a held seat carries a deadline. Sold seats retain their hold ID. |
| `holds` | User, total in paise, creation time, deadline, payment reference and checked status of ACTIVE, PAID, EXPIRED or RELEASED. The API calls a released hold CANCELLED. |
| `hold_seats` | Historical membership with primary key `(hold_id, seat_id)` and foreign keys to both entities. Membership can outlive a hold. |
| `bookings` | One row per paid seat, with purchase price, user and creation time. Foreign keys link the seat, hold and membership. `UNIQUE (seat_id)` rules out a second sale. |
| `idempotency_keys` | User and key, request digest, original JSON response, HTTP status and creation time. |

Indexes cover seat status, seat hold ID, hold status plus deadline and bookings by user. Prices and totals are PostgreSQL integers in paise. Domain timestamps are `BIGINT` epoch milliseconds. The pool converts 64-bit integer results, including counts and revenue, to JavaScript numbers after checking the safe integer range.

## g) Transaction order and expiry

[server/db.js](server/db.js) checks out one [pg client per transaction](https://node-postgres.com/features/transactions), commits on success, rolls back exceptions and releases the connection in a finally block. Ordinary writes share a transaction advisory lock. The explicit demo reset takes it exclusively before clearing the five tables' mutable state.

1. **Hold creation** locks only the requested seats in row and number order with `FOR UPDATE`. When a competing request commits first, the waiting transaction checks the updated rows. It rejects missing, sold or live-held seats before creating any hold. It then writes the hold, membership and matching seat deadlines together.
2. **Payment and release** lock the hold first, check ownership and status, then lock membership seats in the same venue order. Payment samples `clock_timestamp()` after the wait, checks the deadline and current ownership, and commits the bookings, sold seats, payment reference and response together. A second payment sees PAID. Cancellation clears only seats still held by that hold.
3. **Expiry** takes effect at `expires_at <= now`. Reclaiming one expired seat leaves its former hold's other seats alone. This avoids taking extra locks out of order. The sweeper locks expired holds with `SKIP LOCKED`, locks their current seats in venue order and clears only matching HELD rows. A stale payment, cancellation or sweep cannot release a replacement hold.
4. **Reads** use a shared seat map with per-user projections. At load time the database supplies the clock. A monotonic timer bounds cache reuse by the first live deadline. Overlapping reads share a refresh, and an in-flight result is discarded if a commit changed the version. Stats and metrics use a read-only repeatable-read transaction and one clock sample for all checks. The integrity checks exclude expired memberships from live ownership.
5. **Notifications** follow commit. The process advances its version and emits SSE for changes. Replays, failed transactions and declined payments do not publish events. The version, cache, SSE subscribers, rate limits and latency samples are process-local. Use one Express instance until distributed invalidation and delivery have been implemented and tested.

See [PostgreSQL locking](https://www.postgresql.org/docs/current/explicit-locking.html) for row locks and advisory locks, and the [README](README.md) for local setup and deployment.
