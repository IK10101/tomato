import { config } from '../config.js';
import { haversineM } from '../geo.js';

const ROAD_FACTOR = 1.3; // straight line -> road distance
const PREP_SEC = 15 * 60;
const travel = (a, b) => (haversineM(a, b) * ROAD_FACTOR) / config.riderSpeedMps;

/** Seconds until delivery, or null when it makes no sense to estimate. */
export function etaSeconds(order, rider) {
  if (['DELIVERED', 'CANCELLED'].includes(order.status) || order.payment_status !== 'PAID') return null;
  const pickup = { lat: order.pickup_lat, lng: order.pickup_lng };
  const drop = { lat: order.drop_lat, lng: order.drop_lng };
  if (order.status === 'PICKED_UP') return Math.round(travel(rider ?? pickup, drop));

  const age = (Date.now() - new Date(order.created_at).getTime()) / 1000;
  const prepLeft = order.status === 'READY' ? 0 : Math.max(120, PREP_SEC - age);
  const toPickup = rider ? travel(rider, pickup) : 300; // assume 5 min until a rider is assigned
  return Math.round(Math.max(prepLeft, toPickup) + travel(pickup, drop));
}
