// 100 moving riders, 200 orders. Needs a server with ENABLE_EVAL=true.
//   BASE_URL=https://your-app node scripts/simulate.js
import { accept, actors, offers, ping, readyOrder, setStatus, sleep, call } from '../test/helpers.js';

const ORDERS = Number(process.env.ORDERS || 200);
const RIDERS = Number(process.env.RIDERS || 100);
const DURATION = Number(process.env.DURATION_SEC || 120) * 1000;
const center = { lat: 28.67, lng: 77.45 };
const scatter = () => ({ lat: center.lat + (Math.random() - 0.5) * 0.02, lng: center.lng + (Math.random() - 0.5) * 0.02 });

const world = await actors(center, RIDERS, 10, 50, 2);
const carrying = new Map(world.riders.map((r) => [r.id, new Set()]));
const winners = new Map(); // orderId -> riderId
const violations = [];
const delivered = new Set();
let done = false;

async function drive(rider) {
  const at = scatter();
  let lastPing = 0;
  while (!done) {
    try {
      if (Date.now() - lastPing >= 5000) {
        at.lat += (Math.random() - 0.5) * 0.0005;
        at.lng += (Math.random() - 0.5) * 0.0005;
        await ping(rider, at);
        lastPing = Date.now();
      }
      for (const offer of await offers(rider)) {
        const res = await accept(rider, offer.offer_id);
        if (res.status !== 200) continue;
        const prev = winners.get(offer.order_id);
        if (prev && prev !== rider.id) violations.push(`double assignment ${offer.order_id}`);
        winners.set(offer.order_id, rider.id);
        const mine = carrying.get(rider.id);
        mine.add(offer.order_id);
        if (mine.size > rider.capacity) violations.push(`over capacity ${rider.id}`);
        setTimeout(async () => {
          await setStatus(rider, offer.order_id, 'PICKED_UP');
          mine.delete(offer.order_id); // remove before the server frees the slot
          const r = await setStatus(rider, offer.order_id, 'DELIVERED');
          if (r.status === 200) delivered.add(offer.order_id);
        }, 3000 + Math.random() * 5000);
      }
    } catch (e) {
      console.error(e.message);
    }
    await sleep(1000);
  }
}

const drivers = world.riders.map(drive);
await sleep(2000);
const started = Date.now();
const pending = [];
for (let i = 0; i < ORDERS; i++) {
  pending.push(readyOrder(world.customers[i % 50], world.restaurants[i % 10]).catch((e) => console.error(e.message)));
  await sleep(DURATION / ORDERS);
}
await Promise.all(pending);
while (delivered.size < ORDERS && Date.now() - started < DURATION + 90_000) await sleep(1000);
done = true;
await Promise.all(drivers);

console.log({ orders: ORDERS, assigned: winners.size, delivered: delivered.size, violations: violations.length, seconds: Math.round((Date.now() - started) / 1000) });
violations.slice(0, 10).forEach((v) => console.log(v));
if (process.env.ADMIN_TOKEN) console.log((await call('GET', '/api/admin/invariants', { token: process.env.ADMIN_TOKEN })).body);
process.exit(violations.length || delivered.size < ORDERS ? 1 : 0);
