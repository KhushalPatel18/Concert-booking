# Concert Seat Booking — Architecture

## a) Overview

This system manages ticket sales for a 500-seat concert venue (10 rows x 50 seats) under high concurrency. When a show goes on sale, users select seats and place a short-lived hold while completing payment, and unpaid holds automatically expire so seats return to sale. Every hold and payment executes atomically against the server clock and database constraints so a seat can never be sold twice. Idempotency keys ensure safe client retries without duplicate holds or charges.

## b) Seat state machine

Each seat is in one of three states: `AVAILABLE`, `HELD`, or `SOLD`.

- **`AVAILABLE -> HELD`**: A user creates a hold. Hold creation is atomic and all-or-nothing across every requested seat; if any seat is unavailable, no seats are held.
- **`HELD -> SOLD`**: The hold owner completes payment before the hold expires. `SOLD` is terminal.
- **`HELD -> AVAILABLE`**: The hold owner cancels the hold (`DELETE /api/holds/:id`) or the hold expires and is swept by a background job.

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

All endpoints accept and return JSON. User-scoped and mutating endpoints identify the caller with an `X-User-Id` header (`user1`..`user5`), and mutating requests accept (and require) an `Idempotency-Key` header.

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
    "time": "2026-12-09T07:25:05.000Z"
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
    "hold": {
      "id": "hold_abc123",
      "userId": "user1",
      "seatIds": ["A1", "A2"],
      "status": "ACTIVE",
      "expiresAt": "2026-12-09T07:27:05.000Z"
    }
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
- **Request body**: Optional payment payload (or empty `{}`), e.g.:
  ```json
  {
    "simulateFailure": false
  }
  ```
- **Success response (`200 OK`)**:
  ```json
  {
    "holdId": "hold_abc123",
    "userId": "user1",
    "bookings": [
      { "id": "bkg_1", "seatId": "A1", "holdId": "hold_abc123", "userId": "user1" },
      { "id": "bkg_2", "seatId": "A2", "holdId": "hold_abc123", "userId": "user1" }
    ]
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
    "released": true,
    "holdId": "hold_abc123"
  }
  ```
- **Error codes**:
  - `400 MISSING_USER`
  - `400 MISSING_IDEMPOTENCY_KEY`
  - `403 NOT_HOLD_OWNER`
  - `404 NOT_FOUND` (hold `:id` does not exist)
  - `409 HOLD_ALREADY_PAID`
  - `410 HOLD_EXPIRED`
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

Mutating endpoints (`POST /api/holds`, `POST /api/holds/:id/pay`, `DELETE /api/holds/:id`) require an `Idempotency-Key` header:

1. **Same key + same request**: Returns the exact stored HTTP status and response body from the original execution—including stored failures (e.g., `409 SEAT_TAKEN` or `402 PAYMENT_FAILED`)—without re-running the mutation.
2. **Same key + different request body (or target)**: Returns `422 Unprocessable Entity` with `IDEMPOTENCY_KEY_REUSED`.
3. **Scope**: Keys are scoped per user (`X-User-Id`), HTTP method/path, and `Idempotency-Key` value, with a canonical hash of the request body stored alongside the response.

## f) Planned data model

The database layer (SQLite, implemented in a later phase) will use the following tables and configuration:

### Tables
- **`seats`**: Catalog of all 500 seats (`id`, `row`, `number`).
- **`holds`**: Hold records (`id`, `user_id`, `status`, `expires_at`, `created_at`, `updated_at`).
- **`hold_seats`**: Join table linking a hold to its seats (`hold_id`, `seat_id`).
- **`bookings`**: Confirmed seat purchases (`id`, `hold_id`, `seat_id`, `user_id`, `created_at`) with a **`UNIQUE(seat_id)`** constraint as a hard database guarantee against double-selling.
- **`idempotency_keys`**: Stored request hashes and serialized HTTP responses (`user_id`, `idempotency_key`, `method`, `path`, `request_hash`, `status_code`, `response_body`, `created_at`).

### Configuration values
- **`HOLD_TTL_SECONDS`**: Lifetime (in seconds) of a seat hold before it expires.
- **`MAX_SEATS_PER_HOLD`**: Maximum number of seats a single hold request may reserve at once.
- **`RATE_LIMIT_WINDOW_SECONDS` / `RATE_LIMIT_READ_MAX` / `RATE_LIMIT_WRITE_MAX`**: Sliding/fixed window rate-limit controls (`10s`, `120` reads, `20` writes per `userId + IP`).
