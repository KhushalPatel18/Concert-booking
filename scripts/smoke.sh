#!/usr/bin/env bash
set -euo pipefail

# This script creates real holds and bookings. Require an explicit local target.
if [[ ! "${BASE_URL:-}" =~ ^http://(localhost|127\.0\.0\.1):[0-9]+$ ]]; then
  echo 'Set BASE_URL to a local test server with a fresh isolated database.' >&2
  exit 1
fi

echo "=== PostgreSQL Smoke Test (assumes server running on $BASE_URL with HOLD_TTL_SECONDS=5 and fresh DB) ==="

echo ""
echo "1. GET /api/seats (expect 500 seats, all AVAILABLE)"
curl -sS "$BASE_URL/api/seats" | node -e "
const d = JSON.parse(require('fs').readFileSync(0, 'utf8'));
const avail = d.seats.filter(s => s.status === 'AVAILABLE').length;
console.log({ serverTime: d.serverTime, total: d.seats.length, available: avail, sample: d.seats[0] });
if (d.seats.length !== 500 || avail !== 500) process.exit(1);
"

echo ""
echo "2a. user1 holds [A1, A2, A3] -> expect 201"
HOLD1_JSON=$(curl -sS -w "\nHTTP_CODE:%{http_code}" -X POST "$BASE_URL/api/holds" \
  -H "Content-Type: application/json" \
  -H "X-User-Id: user1" \
  -H "Idempotency-Key: smoke-hold-1" \
  -d '{"seatIds":["A1","A2","A3"]}')
echo "$HOLD1_JSON"
HOLD1_ID=$(echo "$HOLD1_JSON" | head -n1 | node -e "console.log(JSON.parse(require('fs').readFileSync(0, 'utf8')).holdId)")

echo ""
echo "2b. user2 tries to hold [A3, A4] -> expect 409 SEAT_TAKEN, and A4 remains AVAILABLE"
curl -sS -w "\nHTTP_CODE:%{http_code}\n" -X POST "$BASE_URL/api/holds" \
  -H "Content-Type: application/json" \
  -H "X-User-Id: user2" \
  -H "Idempotency-Key: smoke-hold-2" \
  -d '{"seatIds":["A3","A4"]}'
curl -sS "$BASE_URL/api/seats" | node -e "
const d = JSON.parse(require('fs').readFileSync(0, 'utf8'));
const a4 = d.seats.find(s => s.id === 'A4');
console.log('A4 status:', a4.status);
if (a4.status !== 'AVAILABLE') process.exit(1);
"

echo ""
echo "3. user2 tries to pay user1's hold ($HOLD1_ID) -> expect 403 NOT_HOLD_OWNER"
curl -sS -w "\nHTTP_CODE:%{http_code}\n" -X POST "$BASE_URL/api/holds/$HOLD1_ID/pay" \
  -H "Content-Type: application/json" \
  -H "X-User-Id: user2" \
  -H "Idempotency-Key: smoke-pay-unowned" \
  -d '{}'

echo ""
echo "4. user1 holds [A10], waits 6s, tries to pay -> expect 410 HOLD_EXPIRED, then user2 holds [A10] -> expect 201"
HOLD_EXP_JSON=$(curl -sS -X POST "$BASE_URL/api/holds" \
  -H "Content-Type: application/json" \
  -H "X-User-Id: user1" \
  -H "Idempotency-Key: smoke-hold-exp" \
  -d '{"seatIds":["A10"]}')
echo "$HOLD_EXP_JSON"
HOLD_EXP_ID=$(echo "$HOLD_EXP_JSON" | node -e "console.log(JSON.parse(require('fs').readFileSync(0, 'utf8')).holdId)")
sleep 6
curl -sS -w "\nHTTP_CODE:%{http_code}\n" -X POST "$BASE_URL/api/holds/$HOLD_EXP_ID/pay" \
  -H "Content-Type: application/json" \
  -H "X-User-Id: user1" \
  -H "Idempotency-Key: smoke-pay-exp" \
  -d '{}'
curl -sS -w "\nHTTP_CODE:%{http_code}\n" -X POST "$BASE_URL/api/holds" \
  -H "Content-Type: application/json" \
  -H "X-User-Id: user2" \
  -H "Idempotency-Key: smoke-hold-a10-u2" \
  -d '{"seatIds":["A10"]}'

echo ""
echo "5. user1 holds [A20], pays -> 200; paying again with NEW Idempotency-Key -> 409 HOLD_ALREADY_PAID"
HOLD20_JSON=$(curl -sS -X POST "$BASE_URL/api/holds" \
  -H "Content-Type: application/json" \
  -H "X-User-Id: user1" \
  -H "Idempotency-Key: smoke-hold-a20" \
  -d '{"seatIds":["A20"]}')
echo "$HOLD20_JSON"
HOLD20_ID=$(echo "$HOLD20_JSON" | node -e "console.log(JSON.parse(require('fs').readFileSync(0, 'utf8')).holdId)")
curl -sS -w "\nHTTP_CODE:%{http_code}\n" -X POST "$BASE_URL/api/holds/$HOLD20_ID/pay" \
  -H "Content-Type: application/json" \
  -H "X-User-Id: user1" \
  -H "Idempotency-Key: smoke-pay-a20-1" \
  -d '{}'
curl -sS -w "\nHTTP_CODE:%{http_code}\n" -X POST "$BASE_URL/api/holds/$HOLD20_ID/pay" \
  -H "Content-Type: application/json" \
  -H "X-User-Id: user1" \
  -H "Idempotency-Key: smoke-pay-a20-2" \
  -d '{}'

echo ""
echo "6a. Repeat hold with SAME Idempotency-Key and body -> expect Idempotent-Replay: true and identical response"
curl -sSi -X POST "$BASE_URL/api/holds" \
  -H "Content-Type: application/json" \
  -H "X-User-Id: user1" \
  -H "Idempotency-Key: smoke-hold-a20" \
  -d '{"seatIds":["A20"]}'

echo ""
echo "6b. Reuse SAME Idempotency-Key with DIFFERENT body -> expect 422 IDEMPOTENCY_KEY_REUSED"
curl -sS -w "\nHTTP_CODE:%{http_code}\n" -X POST "$BASE_URL/api/holds" \
  -H "Content-Type: application/json" \
  -H "X-User-Id: user1" \
  -H "Idempotency-Key: smoke-hold-a20" \
  -d '{"seatIds":["A21"]}'

echo ""
echo "7a. Missing Idempotency-Key -> expect 400 MISSING_IDEMPOTENCY_KEY"
curl -sS -w "\nHTTP_CODE:%{http_code}\n" -X POST "$BASE_URL/api/holds" \
  -H "Content-Type: application/json" \
  -H "X-User-Id: user1" \
  -d '{"seatIds":["A22"]}'

echo ""
echo "7b. Missing/invalid X-User-Id -> expect 400 MISSING_USER"
curl -sS -w "\nHTTP_CODE:%{http_code}\n" -X POST "$BASE_URL/api/holds" \
  -H "Content-Type: application/json" \
  -H "X-User-Id: intruder" \
  -H "Idempotency-Key: smoke-bad-user" \
  -d '{"seatIds":["A22"]}'

echo ""
echo "8. GET /api/stats -> expect ok: true and violations: []"
curl -sS "$BASE_URL/api/stats"
echo ""
