CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY,
  role          text NOT NULL CHECK (role IN ('customer','restaurant','rider','admin')),
  email         text UNIQUE,
  password_hash text,
  name          text,
  lat           double precision,
  lng           double precision,
  capacity      int NOT NULL DEFAULT 2 CHECK (capacity BETWEEN 1 AND 10),
  -- number of accepted, undelivered orders (riders only)
  load          int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT load_within_capacity CHECK (load >= 0 AND load <= capacity)
);

CREATE TABLE IF NOT EXISTS orders (
  id              uuid PRIMARY KEY,
  customer_id     uuid NOT NULL REFERENCES users(id),
  restaurant_id   uuid NOT NULL REFERENCES users(id),
  rider_id        uuid REFERENCES users(id),
  status          text NOT NULL DEFAULT 'PLACED'
                  CHECK (status IN ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
  payment_status  text NOT NULL DEFAULT 'PENDING'
                  CHECK (payment_status IN ('PENDING','PAID','REFUND_REQUIRED')),
  items           jsonb NOT NULL,
  total           numeric(12,2) NOT NULL CHECK (total > 0),
  pickup_lat      double precision NOT NULL,
  pickup_lng      double precision NOT NULL,
  drop_lat        double precision NOT NULL,
  drop_lng        double precision NOT NULL,
  idempotency_key text NOT NULL,
  request_hash    text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS orders_unassigned ON orders (updated_at) WHERE status = 'READY' AND rider_id IS NULL;
CREATE INDEX IF NOT EXISTS orders_rider_active ON orders (rider_id) WHERE status IN ('ACCEPTED','READY','PICKED_UP');

CREATE TABLE IF NOT EXISTS offers (
  id         uuid PRIMARY KEY,
  order_id   uuid NOT NULL REFERENCES orders(id),
  rider_id   uuid NOT NULL REFERENCES users(id),
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','expired','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
-- Database-level guarantees: one live offer and at most one winner per order.
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_offer_per_order ON offers (order_id) WHERE status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS one_accepted_offer_per_order ON offers (order_id) WHERE status = 'accepted';
CREATE INDEX IF NOT EXISTS offers_rider_pending ON offers (rider_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS offers_order ON offers (order_id, created_at);

CREATE TABLE IF NOT EXISTS order_events (
  id       bigserial PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  type     text NOT NULL,
  data     jsonb NOT NULL DEFAULT '{}',
  at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_events_order ON order_events (order_id, id);

CREATE TABLE IF NOT EXISTS payment_events (
  id          text PRIMARY KEY,
  order_id    uuid NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
