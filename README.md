# Tomato Live

Order dispatch and live tracking backend. Node.js (Fastify), PostgreSQL, Redis, BullMQ.
API docs (OpenAPI) are served at `/docs`.

Live: https://tomato-live-eoz4.onrender.com ([API docs](https://tomato-live-eoz4.onrender.com/docs)).
Design notes: [ARCHITECTURE.md](ARCHITECTURE.md).

## Test logins

`POST /api/auth/login` with the email and password, then send `Authorization: Bearer <token>`.

| Role | Email | Password |
|---|---|---|
| Customer | `customer@demo.tomato.test` | `DemoPass123!` |
| Restaurant | `restaurant@demo.tomato.test` | `DemoPass123!` |
| Rider | `rider@demo.tomato.test` | `DemoPass123!` |

Create them on a new deployment with `node scripts/seed-demo.js` (set `BASE_URL`).
The admin account comes from `ADMIN_EMAIL` / `ADMIN_PASSWORD` and is not published here.

## Feature status

| Item | Status |
|---|---|
| M1 auth and roles, validation, error format | Done |
| M2 state machine, idempotent creation | Done, integration tested |
| M3 rider locations, offline after 60 s | Done, offline checked manually |
| M4 dispatch, 30 s offers, race safety | Done, integration and load tested |
| M5 SSE tracking with ETA | Done; ETA is a distance-based estimate |
| M6 signed, idempotent payment webhook | Done, integration tested |
| M7 AI support and delay reasons | Template path tested; model path (needs `ANTHROPIC_API_KEY`) not tested |
| G1 race tests, G2 simulator | Done |
| Bonus: batching, surge, rate limiting | Done, each checked once locally |
| Frontend | Not built (optional) |
| Docker image and Compose | Compose file not tested |

Load run on the live deployment (26 Dec 2026): 300 orders, 100 riders, 300 delivered,
0 violations seen by the simulator, 131 s.

## AI usage log

| Date | Tool | Used for |
|---|---|---|
| 26 Dec 2026 | Claude (Anthropic) | Generated the design, source code, tests, simulator, deployment files and documentation from the problem statement; ran tests and a load simulation in its sandbox |
| 26 Dec 2026 | Claude (Anthropic) | Guidance on Render deployment and verification |

My part: created the repository, deployed to Render and ran the simulator against the live app.

## Run

```bash
docker compose up --build          # everything, on http://localhost:3000
```

Without Docker: run Postgres and Redis (6.2+), copy `.env.example` to `.env`, then
`npm ci && node --env-file=.env src/server.js`.

```bash
npm test            # integration and race tests (server must be running, ENABLE_EVAL=true)
npm run simulate    # 100 moving riders, 200 orders; BASE_URL, ORDERS, RIDERS, DURATION_SEC
```

Deploy: push to GitHub, then Render → New → Blueprint (`render.yaml`). Free instances sleep
when idle and have limits, so use a paid instance if the evaluation must not hit a cold start.

## API

| Method and path | Who |
|---|---|
| POST `/api/auth/register`, `/api/auth/login` | public |
| POST `/api/orders` (`Idempotency-Key`) | customer |
| GET `/api/orders/:id` | participants, admin |
| POST `/api/orders/:id/status` `{status}` | by role |
| GET `/api/orders/:id/track` (SSE) | participants, admin |
| POST `/api/riders/:id/location` `{lat,lng}` | that rider |
| GET `/api/riders/:id/offers` | that rider |
| POST `/api/riders/:id/offers/:offerId/accept` | that rider |
| POST `/api/payments/webhook` | signed |
| POST `/api/support/ask` `{question, order_id?}` | customer, admin |
| GET `/api/admin/delays`, `/api/admin/invariants` | admin |
| POST `/api/eval/actors` | only if `ENABLE_EVAL=true` (unauthenticated: test use only) |

Order body: `{"restaurant_id": "...", "items": [{"name": "Dosa", "qty": 2, "price": 120}], "drop": {"lat": 0, "lng": 0}}`.
`total` may be sent instead of priced items. `drop` defaults to the customer's saved location.
Prices come from the client because there is no menu service; a real system must price server-side.

Errors are always `{"error": {"code", "message", "details?"}}`.

### State machine

`PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`

- Restaurant: ACCEPTED (only after payment), READY. Rider: PICKED_UP, DELIVERED.
- Cancel: customer while PLACED; restaurant any time before pickup. A paid cancellation is marked `REFUND_REQUIRED`.

### Tracking (SSE)

Send `Authorization: Bearer`, or `?token=` for browser `EventSource`. Events: `snapshot`,
`status`, `location`, `eta`. The stream closes on DELIVERED or CANCELLED. On reconnect the
client gets a fresh snapshot. ETA = straight-line distance × 1.3 at 5 m/s, combined with the
remaining preparation time (15 min assumed). It ignores traffic and extra stops on batched trips.

### Payments

`X-Signature: t=<unix>,v1=<hmac>` over `<t>.<raw body>`, compared in constant time.
Forged or older than 300 s → 401. A re-delivered event id → `200 {"duplicate": true}` with no
effect (so the provider stops retrying). Wrong amount → 422 and the event is not consumed.

### AI support

Facts are read from the database through four tools that take no arguments, so the model
cannot look at another order. Replies claiming a state the order is not in are discarded and
a template built from the same facts is returned. The response always carries the real
`status`. Without `ANTHROPIC_API_KEY` only templates are used. The claim check is a
pattern match, a second line of defence rather than a proof. Delay reasons are rule-based
(`src/modules/delays.js`).

## Walkthrough questions

**How is double assignment prevented?**
1. Every dispatch and accept runs in a transaction that locks the order row first, then the rider row.
2. Partial unique indexes allow one pending and one accepted offer per order.
3. Pending offers count against capacity, so parallel orders cannot over-offer a rider.
4. `CHECK (load <= capacity)` is the last line of defence.
5. Dispatchers take rider locks with `SKIP LOCKED`, so they never wait on each other.

The queue is only a trigger. Duplicate or lost jobs cannot break these rules; a sweeper
(every 2 s) recovers lost work.

**What if a rider accepts after the timeout?**
Accept checks `expires_at` against the database clock inside the transaction, so it gets
`409 OFFER_EXPIRED` even if the expiry job has not run. The order goes to the next rider; the
same rider is not asked again for 120 s. A retry of a successful accept returns 200.

**How do location writes scale?**
A ping does not touch Postgres: `GEOADD`, `ZADD`, `PUBLISH`. 10,000 riders pinging every 5 s is
2,000 pings/s, well within one Redis node (not load-tested here at that size). Only the latest
position is kept, so memory grows with riders, not pings. Beyond one node, shard the GEO keys by
city and run more API instances; rate limits and pub/sub already go through Redis. Riders
silent for 60 s are ignored by queries immediately and removed by the sweeper.

## Bonus features

- **Batching:** a rider already collecting from the same restaurant, with a drop within 2 km, is preferred.
- **Surge-aware assignment:** radius grows from 5 to 8 km when waiting orders outnumber nearby riders.
- **Rate limiting:** Redis-backed, per user (per IP if anonymous), 1200/min by default.

## Known limits

- An accepted order stays with its rider if they later go offline; it is flagged `RIDER_OFFLINE` for ops.
- Schema is applied at startup; there are no versioned migrations.
- No refresh tokens or token revocation.
