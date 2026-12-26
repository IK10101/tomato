# Architecture

## Diagram

```mermaid
flowchart LR
  Client[Customer / Restaurant / Rider] -->|REST + JWT| API[HTTP API]
  Pay[Mock payment provider] -->|signed webhook| API
  API -->|transactions| PG[(Postgres)]
  API -->|jobs| Q[[BullMQ on Redis]]
  Q --> W[Dispatch worker + sweeper]
  W -->|row locks| PG
  W -->|GEOSEARCH| R[(Redis GEO + last seen)]
  API -->|pings| R
  API -->|publish| PS{{Redis pub/sub}}
  W -->|publish| PS
  PS --> SSE[SSE gateway]
  SSE --> Client
  API -.->|support, optional| LLM[Claude API]
```

The API, gateway and worker ship as one process. `ROLE=api|worker|all` separates them.

## Order flow

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: paid, restaurant
  ACCEPTED --> READY: restaurant
  READY --> PICKED_UP: assigned rider
  PICKED_UP --> DELIVERED: rider
  PLACED --> CANCELLED
  ACCEPTED --> CANCELLED
  READY --> CANCELLED
```

## Data model

```mermaid
erDiagram
  users ||--o{ orders : "places, cooks, delivers"
  users ||--o{ offers : receives
  orders ||--o{ offers : has
  orders ||--o{ order_events : logs
  orders ||--o{ payment_events : "paid by"
  users { uuid id  text role  int capacity  int load }
  orders { uuid id  text status  text payment_status  numeric total  uuid rider_id  text idempotency_key }
  offers { uuid id  uuid order_id  uuid rider_id  text status  timestamptz expires_at }
  order_events { bigint id  uuid order_id  text type  timestamptz at }
  payment_events { text id  uuid order_id }
```

Full definitions: [`src/schema.sql`](src/schema.sql). Redis holds `riders:geo` (positions),
`riders:seen` (last ping), the job queue and rate-limit counters.

Key constraints: unique `(customer_id, idempotency_key)`, one pending and one accepted offer
per order (partial unique indexes), and `load <= capacity`.

## Trade-offs

| Choice | Why | Cost |
|---|---|---|
| Postgres row locks for assignment | Correct even with duplicate jobs and many workers | Accepts for one rider are serialized |
| `SKIP LOCKED` on candidate riders | No deadlocks or waiting | A briefly locked nearest rider can be passed over |
| One offer at a time per order | Simple, no competing winners | Slow when several riders ignore offers in a row |
| Locations only in Redis | Pings never load Postgres | No location history; lost if Redis is wiped, until the next ping |
| Sweeper in addition to the queue | Recovers lost jobs and restarts | Periodic query even when idle |
| Redis pub/sub for tracking | Simple, works across instances | No replay; clients get a new snapshot on reconnect |
| SSE instead of WebSocket | Updates only flow to the client | No client-to-server channel |
| Rule-based delay reasons | Repeatable and explainable | Fixed thresholds |
| Single deployable | Easy to run and review | Parts share resources unless `ROLE` is used |
