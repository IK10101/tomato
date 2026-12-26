// SSE gateway. Events: snapshot, status, location, eta.
import { bearer, verifyToken } from '../auth.js';
import { AppError } from '../errors.js';
import { one } from '../db.js';
import { subscribe } from '../events.js';
import { etaSeconds } from './eta.js';
import { getLocation } from './riderStore.js';
import { idParams, loadVisibleOrder, orderView } from './orders.js';

const FINAL = ['DELIVERED', 'CANCELLED'];

export default async function trackingRoutes(app) {
  const open = new Set();
  app.addHook('preClose', async () => open.forEach((close) => close()));

  app.get('/api/orders/:id/track', {
    schema: {
      tags: ['tracking'],
      description: 'Server-Sent Events. Send a Bearer header, or ?token= for browser EventSource.',
      security: [{ bearer: [] }],
      params: idParams,
      querystring: { type: 'object', properties: { token: { type: 'string' } } },
    },
  }, async (req, reply) => {
    const user = verifyToken(bearer(req) ?? req.query.token ?? '');
    if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Missing or invalid token');
    let order = await loadVisibleOrder(user, req.params.id);

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'access-control-allow-origin': '*',
    });

    let closed = false;
    let riderId = null;
    const unsubscribers = [];
    const send = (event, data) => !closed && res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribers.forEach((off) => off());
      open.delete(close);
      res.end();
    };
    const heartbeat = setInterval(() => !closed && res.write(': ping\n\n'), 15_000);
    open.add(close);
    res.on('close', close);

    const listen = async (channel, fn) => {
      const off = await subscribe(channel, fn);
      if (closed) off();
      else unsubscribers.push(off);
    };

    const followRider = async (id) => {
      if (!id || riderId) return;
      riderId = id;
      await listen(`rider:${id}`, (msg) => {
        if (FINAL.includes(order.status)) return;
        send('location', { lat: msg.lat, lng: msg.lng, at: msg.at });
        send('eta', { eta_seconds: etaSeconds(order, msg) });
      });
    };

    const onStatus = async () => {
      // re-read so that out-of-order messages can never move the status backwards
      order = await one('SELECT * FROM orders WHERE id=$1', [order.id]);
      send('status', { status: order.status, rider_id: order.rider_id });
      await followRider(order.rider_id);
      const rider = order.rider_id ? await getLocation(order.rider_id) : null;
      send('eta', { eta_seconds: etaSeconds(order, rider) });
      if (FINAL.includes(order.status)) close();
    };

    try {
      // subscribe first, then snapshot, so no update falls in between
      await listen(`order:${order.id}`, () => onStatus().catch((e) => req.log.error(e)));
      order = await one('SELECT * FROM orders WHERE id=$1', [order.id]);
      send('snapshot', await orderView(order));
      await followRider(order.rider_id);
      if (FINAL.includes(order.status)) close();
    } catch (e) {
      req.log.error(e);
      close();
    }
  });
}
