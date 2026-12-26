// Integration tests. Start the server first with ENABLE_EVAL=true (see README).
import test from 'node:test';
import assert from 'node:assert/strict';
import { accept, actors, call, createOrder, offers, ping, randomSpot, readyOrder, setStatus, sleep, webhook } from './helpers.js';

async function until(fn, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await sleep(200);
  }
  throw new Error('condition not met in time');
}

test('idempotent creation, also under parallel retries', async () => {
  const { customers: [c], restaurants: [r] } = await actors(randomSpot(), 0);
  const results = await Promise.all(Array.from({ length: 10 }, () => createOrder(c, r, 'same-key')));
  assert.equal(new Set(results.map((x) => x.body.id)).size, 1);
  assert.equal((await createOrder(c, r, 'same-key', 999)).status, 422);
});

test('illegal transitions and unpaid acceptance are rejected', async () => {
  const { customers: [c], restaurants: [r] } = await actors(randomSpot(), 0);
  const { body: order } = await createOrder(c, r);
  assert.equal((await setStatus(r, order.id, 'ACCEPTED')).body.error.code, 'PAYMENT_REQUIRED');
  assert.equal((await setStatus(r, order.id, 'DELIVERED')).body.error.code, 'ILLEGAL_TRANSITION');
  assert.equal((await setStatus(c, order.id, 'ACCEPTED')).status, 403);
});

test('webhook: forged, stale, wrong amount and replayed events', async () => {
  const { customers: [c], restaurants: [r] } = await actors(randomSpot(), 0);
  const { body: order } = await createOrder(c, r);
  assert.equal((await webhook(order.id, 250, { secret: 'nope' })).status, 401);
  assert.equal((await webhook(order.id, 250, { t: 1000 })).status, 401);
  assert.equal((await webhook(order.id, 1)).status, 422);
  assert.equal((await webhook(order.id, 250, { id: 'evt_' + order.id })).body.duplicate, false);
  assert.equal((await webhook(order.id, 250, { id: 'evt_' + order.id })).body.duplicate, true);
});

test('race: parallel accepts of one offer assign exactly once', async () => {
  const spot = randomSpot();
  const { riders: [rider], customers: [c], restaurants: [r] } = await actors(spot);
  await ping(rider, spot);
  await readyOrder(c, r);
  const [offer] = await until(async () => { const o = await offers(rider); return o.length && o; });
  const results = await Promise.all(Array.from({ length: 20 }, () => accept(rider, offer.offer_id)));
  assert.ok(results.every((x) => x.status === 200));
  const view = await call('GET', `/api/orders/${offer.order_id}`, { token: c.token });
  assert.equal(view.body.rider_id, rider.id);
});

test('race: many orders, few riders never exceeds capacity or double-offers', async () => {
  const spot = randomSpot();
  const { riders, customers: [c], restaurants: [r] } = await actors(spot, 5, 1, 1, 2);
  await Promise.all(riders.map((x) => ping(x, spot)));
  await Promise.all(Array.from({ length: 30 }, () => readyOrder(c, r)));
  await sleep(3000);
  const all = (await Promise.all(riders.map(offers))).map((list, i) => ({ rider: riders[i], list }));
  assert.ok(all.every((x) => x.list.length <= 2), 'pending offers exceed capacity');
  const ids = all.flatMap((x) => x.list.map((o) => o.order_id));
  assert.equal(ids.length, 10);
  assert.equal(new Set(ids).size, ids.length);
  const accepted = await Promise.all(all.flatMap((x) => x.list.map((o) => accept(x.rider, o.offer_id))));
  assert.equal(accepted.filter((x) => x.status === 200).length, 10);
});

test('late accept is refused and the offer moves to the next rider', { timeout: 60_000 }, async () => {
  const spot = randomSpot();
  const { riders: [near, far], customers: [c], restaurants: [r] } = await actors(spot, 2);
  await ping(near, spot);
  await ping(far, { lat: spot.lat + 0.02, lng: spot.lng });
  await readyOrder(c, r);
  // whichever rider is offered first lets it lapse (the restaurant sits near, not on, `spot`)
  const first = await until(async () => {
    for (const rider of [near, far]) {
      const [offer] = await offers(rider);
      if (offer) return { rider, offer };
    }
  });
  await sleep(new Date(first.offer.expires_at) - Date.now() + 500);
  assert.equal((await accept(first.rider, first.offer.offer_id)).body.error.code, 'OFFER_EXPIRED');
  const other = first.rider === near ? far : near;
  await ping(other, spot);
  assert.ok(await until(async () => (await offers(other))[0]));
});

test('tracking stream delivers snapshot, assignment, location and ETA', async () => {
  const spot = randomSpot();
  const { riders: [rider], customers: [c], restaurants: [r] } = await actors(spot);
  await ping(rider, spot);
  const order = await readyOrder(c, r);
  const abort = new AbortController();
  const res = await fetch(`${process.env.BASE_URL || 'http://localhost:3000'}/api/orders/${order.id}/track?token=${c.token}`, { signal: abort.signal });
  let seen = '';
  const reading = (async () => { for await (const chunk of res.body) seen += Buffer.from(chunk).toString(); })().catch(() => {});
  const [offer] = await until(async () => { const o = await offers(rider); return o.length && o; });
  await accept(rider, offer.offer_id);
  await until(async () => { await ping(rider, spot); return seen.includes('event: location') && seen.includes('event: eta'); });
  assert.match(seen, /event: snapshot/);
  assert.match(seen, /event: status/);
  abort.abort();
  await reading;
});

test('support answers from real data', async () => {
  const { customers: [c], restaurants: [r] } = await actors(randomSpot(), 0);
  const { body: order } = await createOrder(c, r);
  const { body } = await call('POST', '/api/support/ask', { token: c.token, body: { order_id: order.id, question: 'where is my order?' } });
  assert.equal(body.status, 'PLACED');
  assert.doesNotMatch(body.answer, /has been delivered|on its way/i);
});
