import { createHash, randomUUID } from 'node:crypto';
import { addEvent, one, tx } from '../db.js';
import { requireRole } from '../auth.js';
import { AppError, conflict, forbidden, notFound } from '../errors.js';
import { publish } from '../events.js';
import { enqueueDispatch } from '../dispatch/queue.js';
import { etaSeconds } from './eta.js';
import { getLocation } from './riderStore.js';
import { STATUSES, checkTransition } from './stateMachine.js';

export const uuid = { type: 'string', format: 'uuid' };
export const idParams = { type: 'object', required: ['id'], properties: { id: uuid } };
const point = {
  type: 'object',
  required: ['lat', 'lng'],
  properties: { lat: { type: 'number', minimum: -85, maximum: 85 }, lng: { type: 'number', minimum: -180, maximum: 180 } },
};

export const serialize = (o) => ({
  id: o.id,
  status: o.status,
  total: Number(o.total),
  payment_status: o.payment_status,
  customer_id: o.customer_id,
  restaurant_id: o.restaurant_id,
  rider_id: o.rider_id,
  items: o.items,
  pickup: { lat: o.pickup_lat, lng: o.pickup_lng },
  drop: { lat: o.drop_lat, lng: o.drop_lng },
  created_at: o.created_at,
  updated_at: o.updated_at,
});

export function canView(user, o) {
  return user.role === 'admin' || [o.customer_id, o.restaurant_id, o.rider_id].includes(user.sub);
}

export async function loadVisibleOrder(user, id) {
  const order = await one('SELECT * FROM orders WHERE id=$1', [id]);
  if (!order) throw notFound('Order');
  if (!canView(user, order)) throw forbidden();
  return order;
}

export async function orderView(order) {
  const rider = order.rider_id ? await getLocation(order.rider_id) : null;
  return { ...serialize(order), rider_location: rider, eta_seconds: etaSeconds(order, rider) };
}

async function createOrder(user, key, body) {
  const items = (body.items ?? []).map((i) => ({ name: i.name, qty: i.qty ?? 1, price: i.price }));
  const computed = items.every((i) => i.price !== undefined)
    ? Math.round(items.reduce((sum, i) => sum + i.qty * i.price, 0) * 100) / 100
    : 0;
  const total = computed || body.total;
  if (!total) throw new AppError(400, 'VALIDATION_ERROR', 'Provide priced items or a total');
  if (computed && body.total !== undefined && Math.abs(body.total - computed) > 0.001) {
    throw new AppError(400, 'VALIDATION_ERROR', 'total does not match the items');
  }

  const restaurant = await one(`SELECT lat, lng FROM users WHERE id=$1 AND role='restaurant'`, [body.restaurant_id]);
  if (!restaurant) throw notFound('Restaurant');
  const customer = await one('SELECT lat, lng FROM users WHERE id=$1', [user.sub]);
  const drop = body.drop ?? customer;
  if (drop?.lat == null || restaurant.lat == null) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Delivery and restaurant locations are required');
  }

  const hash = createHash('sha256')
    .update(JSON.stringify([body.restaurant_id, items, total, drop.lat, drop.lng]))
    .digest('hex');

  return tx(async (c) => {
    // A concurrent duplicate blocks here on the unique index until the first one commits.
    const inserted = await c.query(
      `INSERT INTO orders (id, customer_id, restaurant_id, items, total, pickup_lat, pickup_lng,
                           drop_lat, drop_lng, idempotency_key, request_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (customer_id, idempotency_key) DO NOTHING RETURNING *`,
      [randomUUID(), user.sub, body.restaurant_id, JSON.stringify(items), total,
        restaurant.lat, restaurant.lng, drop.lat, drop.lng, key, hash],
    );
    if (inserted.rowCount) {
      await addEvent(c, inserted.rows[0].id, 'PLACED');
      return { order: inserted.rows[0], replayed: false };
    }
    const existing = (
      await c.query('SELECT * FROM orders WHERE customer_id=$1 AND idempotency_key=$2', [user.sub, key])
    ).rows[0];
    if (existing.request_hash !== hash) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'Key was already used with a different request');
    }
    return { order: existing, replayed: true };
  });
}

async function changeStatus(user, orderId, to) {
  const { order, freed } = await tx(async (c) => {
    const current = (await c.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [orderId])).rows[0];
    if (!current) throw notFound('Order');
    if (!canView(user, current)) throw forbidden();
    checkTransition(user, current, to);
    if (to === 'ACCEPTED' && current.payment_status !== 'PAID') {
      throw conflict('PAYMENT_REQUIRED', 'Order cannot be accepted before payment succeeds');
    }
    if (to === 'PICKED_UP' && !current.rider_id) throw conflict('NO_RIDER', 'No rider is assigned yet');

    const paidCancel = to === 'CANCELLED' && current.payment_status === 'PAID';
    const updated = (
      await c.query('UPDATE orders SET status=$1, payment_status=$2, updated_at=now() WHERE id=$3 RETURNING *', [
        to, paidCancel ? 'REFUND_REQUIRED' : current.payment_status, orderId,
      ])
    ).rows[0];
    const done = to === 'DELIVERED' || to === 'CANCELLED';
    if (done && current.rider_id) await c.query('UPDATE users SET load=load-1 WHERE id=$1', [current.rider_id]);
    if (to === 'CANCELLED') {
      await c.query(`UPDATE offers SET status='cancelled' WHERE order_id=$1 AND status='pending'`, [orderId]);
    }
    await addEvent(c, orderId, to, { by: user.role });
    return { order: updated, freed: done && Boolean(current.rider_id) };
  });

  await publish(`order:${orderId}`, { type: 'status', order_id: orderId, status: order.status, rider_id: order.rider_id });
  if (order.status === 'READY') await enqueueDispatch(orderId);
  if (freed) {
    // capacity just opened up: retry the oldest waiting order right away
    const waiting = await one(`SELECT id FROM orders WHERE status='READY' AND rider_id IS NULL ORDER BY updated_at LIMIT 1`);
    if (waiting) await enqueueDispatch(waiting.id);
  }
  return order;
}

export default async function orderRoutes(app) {
  app.post('/api/orders', {
    preHandler: requireRole('customer'),
    schema: {
      tags: ['orders'],
      security: [{ bearer: [] }],
      headers: {
        type: 'object',
        required: ['idempotency-key'],
        properties: { 'idempotency-key': { type: 'string', minLength: 1, maxLength: 200 } },
      },
      body: {
        type: 'object',
        required: ['restaurant_id'],
        properties: {
          restaurant_id: uuid,
          items: {
            type: 'array',
            maxItems: 50,
            items: {
              type: 'object',
              required: ['name'],
              properties: {
                name: { type: 'string', minLength: 1, maxLength: 200 },
                qty: { type: 'integer', minimum: 1, maximum: 100 },
                price: { type: 'number', exclusiveMinimum: 0, maximum: 100000 },
              },
            },
          },
          total: { type: 'number', exclusiveMinimum: 0, maximum: 10_000_000 },
          drop: point,
        },
      },
    },
  }, async (req, reply) => {
    const { order, replayed } = await createOrder(req.user, req.headers['idempotency-key'], req.body);
    reply.header('Idempotent-Replayed', String(replayed)).code(201);
    return serialize(order);
  });

  app.get('/api/orders/:id', {
    preHandler: requireRole(),
    schema: { tags: ['orders'], security: [{ bearer: [] }], params: idParams },
  }, async (req) => orderView(await loadVisibleOrder(req.user, req.params.id)));

  app.post('/api/orders/:id/status', {
    preHandler: requireRole(),
    schema: {
      tags: ['orders'],
      security: [{ bearer: [] }],
      params: idParams,
      body: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: STATUSES } } },
    },
  }, async (req) => serialize(await changeStatus(req.user, req.params.id, req.body.status)));
}
