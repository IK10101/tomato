// All dispatch decisions. Postgres row locks make them safe under any amount of parallelism.
// Lock order everywhere: order row first, then rider row. Never the other way round.
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { addEvent, one, query, tx } from '../db.js';
import { AppError, conflict, notFound } from '../errors.js';
import { publish } from '../events.js';
import { haversineM } from '../geo.js';
import { nearbyRiders } from '../modules/riderStore.js';
import { enqueueDispatch, enqueueExpiry } from './queue.js';

/** Surge: more waiting orders than online riders means we search a wider area. */
async function searchRadiusKm(onlineCount) {
  const { n } = await one(`SELECT count(*)::int AS n FROM orders WHERE status='READY' AND rider_id IS NULL`);
  return n > onlineCount ? config.surgeRadiusKm : config.radiusKm;
}

/**
 * Rank candidates by distance to the restaurant. Batching: a rider already heading to the
 * same restaurant, with a drop close to ours, gets a 1.5 km head start.
 */
async function rank(order, candidates) {
  const { rows } = await query(
    `SELECT rider_id, drop_lat, drop_lng FROM orders
      WHERE rider_id = ANY($1::uuid[]) AND restaurant_id = $2 AND status = 'READY'`,
    [candidates.map((c) => c.riderId), order.restaurant_id],
  );
  const drop = { lat: order.drop_lat, lng: order.drop_lng };
  const batchable = new Set(
    rows.filter((r) => haversineM(drop, { lat: r.drop_lat, lng: r.drop_lng }) < 2000).map((r) => r.rider_id),
  );
  const score = (c) => c.distanceM - (batchable.has(c.riderId) ? 1500 : 0);
  return [...candidates].sort((a, b) => score(a) - score(b));
}

export async function dispatchOrder(orderId) {
  const order = await one('SELECT * FROM orders WHERE id=$1', [orderId]);
  if (!order || order.status !== 'READY' || order.rider_id) return null;

  const pickup = { lat: order.pickup_lat, lng: order.pickup_lng };
  let candidates = await nearbyRiders(pickup, config.surgeRadiusKm);
  const radiusM = (await searchRadiusKm(candidates.length)) * 1000;
  candidates = candidates.filter((c) => c.distanceM <= radiusM);
  if (!candidates.length) return null;
  candidates = await rank(order, candidates);

  const offer = await tx(async (c) => {
    const locked = (await c.query('SELECT status, rider_id FROM orders WHERE id=$1 FOR UPDATE', [orderId])).rows[0];
    if (locked.status !== 'READY' || locked.rider_id) return null;
    const live = await c.query(`SELECT 1 FROM offers WHERE order_id=$1 AND status='pending'`, [orderId]);
    if (live.rowCount) return null;
    const tried = await c.query(
      `SELECT rider_id FROM offers WHERE order_id=$1 AND created_at > now() - ($2 * interval '1 millisecond')`,
      [orderId, config.reofferCooldownMs],
    );
    const skip = new Set(tried.rows.map((r) => r.rider_id));

    for (const { riderId } of candidates) {
      if (skip.has(riderId)) continue;
      // SKIP LOCKED: never wait for a rider another dispatcher is considering (no deadlocks).
      const rider = (
        await c.query(`SELECT load, capacity FROM users WHERE id=$1 AND role='rider' FOR NO KEY UPDATE SKIP LOCKED`, [
          riderId,
        ])
      ).rows[0];
      if (!rider) continue;
      // Pending offers reserve capacity, so a rider is never offered more than they can carry.
      const { pending } = (
        await c.query(
          `SELECT count(*)::int AS pending FROM offers
            WHERE rider_id=$1 AND status='pending' AND expires_at > clock_timestamp()`,
          [riderId],
        )
      ).rows[0];
      if (rider.load + pending >= rider.capacity) continue;

      const id = randomUUID();
      await c.query(
        `INSERT INTO offers (id, order_id, rider_id, expires_at)
         VALUES ($1,$2,$3, clock_timestamp() + ($4 * interval '1 millisecond'))`,
        [id, orderId, riderId, config.offerTtlMs],
      );
      await addEvent(c, orderId, 'OFFERED', { rider_id: riderId, offer_id: id });
      return { id, riderId };
    }
    return null;
  });

  if (offer) await enqueueExpiry(offer.id, config.offerTtlMs);
  return offer;
}

export async function expireOffer(offerId) {
  const row = await one(
    `UPDATE offers SET status='expired'
      WHERE id=$1 AND status='pending' AND expires_at <= clock_timestamp() RETURNING order_id`,
    [offerId],
  );
  if (row) await enqueueDispatch(row.order_id);
}

export async function acceptOffer(riderId, offerId) {
  const found = await one('SELECT order_id FROM offers WHERE id=$1 AND rider_id=$2', [offerId, riderId]);
  if (!found) throw notFound('Offer');
  const orderId = found.order_id;

  const result = await tx(async (c) => {
    const order = (await c.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [orderId])).rows[0];
    const rider = (await c.query('SELECT load, capacity FROM users WHERE id=$1 FOR NO KEY UPDATE', [riderId])).rows[0];
    const offer = (
      await c.query('SELECT status, expires_at <= clock_timestamp() AS late FROM offers WHERE id=$1 FOR UPDATE', [
        offerId,
      ])
    ).rows[0];

    if (offer.status === 'accepted') return { replay: true }; // client retry
    if (offer.status !== 'pending' || offer.late) {
      throw conflict('OFFER_EXPIRED', 'This offer is no longer available');
    }
    if (order.status !== 'READY' || order.rider_id) throw conflict('ORDER_UNAVAILABLE', 'Order is no longer available');
    if (rider.load >= rider.capacity) throw new AppError(409, 'CAPACITY_EXCEEDED', 'Rider is at capacity');

    await c.query('UPDATE orders SET rider_id=$1, updated_at=now() WHERE id=$2', [riderId, orderId]);
    await c.query('UPDATE users SET load=load+1 WHERE id=$1', [riderId]);
    await c.query(`UPDATE offers SET status='accepted' WHERE id=$1`, [offerId]);
    await addEvent(c, orderId, 'RIDER_ASSIGNED', { rider_id: riderId });
    return { status: order.status };
  });

  if (!result.replay) {
    await publish(`order:${orderId}`, { type: 'status', order_id: orderId, status: result.status, rider_id: riderId });
  }
  return { order_id: orderId, rider_id: riderId, offer_id: offerId };
}

/** Safety net for lost jobs, restarts, and orders that had no rider available earlier. */
export async function sweep() {
  await query(`UPDATE offers SET status='expired' WHERE status='pending' AND expires_at <= clock_timestamp()`);
  const { rows } = await query(
    `SELECT id FROM orders o WHERE status='READY' AND rider_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM offers f WHERE f.order_id=o.id AND f.status='pending')
      ORDER BY updated_at LIMIT 500`,
  );
  for (const { id } of rows) await enqueueDispatch(id);
}
