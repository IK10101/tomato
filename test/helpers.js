import { createHmac, randomUUID } from 'node:crypto';

export const BASE = process.env.BASE_URL || 'http://localhost:3000';
export const SECRET = process.env.PAYMENT_WEBHOOK_SECRET || 'whsec_aiopen_r2_test';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function call(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(token && { authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

export const actors = async (near, riders = 1, restaurants = 1, customers = 1, capacity = 2) => {
  const res = await call('POST', '/api/eval/actors', {
    body: { riders, restaurants, customers, near, rider_capacity: capacity },
  });
  if (res.status !== 201) throw new Error(`eval actors failed: ${res.status} (is ENABLE_EVAL=true?)`);
  return res.body;
};

/** A random spot, so test runs do not see each other's riders. */
export const randomSpot = () => ({ lat: -40 + Math.random() * 80, lng: -170 + Math.random() * 340 });

export function webhook(orderId, amount, { id = `evt_${randomUUID()}`, t = Math.floor(Date.now() / 1000), secret = SECRET } = {}) {
  const raw = JSON.stringify({ id, type: 'payment.succeeded', data: { order_id: orderId, amount } });
  const v1 = createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return call('POST', '/api/payments/webhook', { body: raw, headers: { 'x-signature': `t=${t},v1=${v1}` } });
}

export const createOrder = (customer, restaurant, key = randomUUID(), total = 250) =>
  call('POST', '/api/orders', {
    token: customer.token,
    headers: { 'idempotency-key': key },
    body: { restaurant_id: restaurant.id, total },
  });

export const setStatus = (actor, orderId, status) =>
  call('POST', `/api/orders/${orderId}/status`, { token: actor.token, body: { status } });

export async function readyOrder(customer, restaurant) {
  const { body: order } = await createOrder(customer, restaurant);
  await webhook(order.id, order.total);
  await setStatus(restaurant, order.id, 'ACCEPTED');
  await setStatus(restaurant, order.id, 'READY');
  return order;
}

export const ping = (rider, at) => call('POST', `/api/riders/${rider.id}/location`, { token: rider.token, body: at });
export const offers = async (rider) =>
  (await call('GET', `/api/riders/${rider.id}/offers`, { token: rider.token })).body.offers;
export const accept = (rider, offerId) =>
  call('POST', `/api/riders/${rider.id}/offers/${offerId}/accept`, { token: rider.token });
