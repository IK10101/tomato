// Deterministic delay classification from the order's event log. No model involved.
const MIN = 60_000;
const LIMITS = { payment: 5 * MIN, accept: 5 * MIN, kitchen: 20 * MIN, assign: 3 * MIN, pickup: 10 * MIN, transit: 25 * MIN };

export const REASONS = {
  PAYMENT_PENDING: 'payment has not been confirmed yet',
  RESTAURANT_SLOW_TO_ACCEPT: 'the restaurant took a long time to accept the order',
  KITCHEN_SLOW: 'the food is taking longer than usual to prepare',
  NO_RIDER_AVAILABLE: 'no nearby rider has taken the order yet',
  RIDER_SLOW_TO_PICKUP: 'the assigned rider is taking long to pick up the food',
  RIDER_OFFLINE: 'we have lost the live location of the rider',
  SLOW_DELIVERY: 'the ride to you is taking longer than usual',
};

export function classify(order, events, rider, now = Date.now()) {
  const at = (type) => {
    const e = events.find((x) => x.type === type);
    return e ? new Date(e.at).getTime() : null;
  };
  const end = at('DELIVERED') ?? at('CANCELLED') ?? now;
  const reasons = [];
  const stage = (code, from, to, limit) => {
    if (from !== null && (to ?? end) - from > limit) reasons.push(code);
  };
  const paid = at('PAYMENT_SUCCEEDED');
  const ready = at('READY');
  const assigned = at('RIDER_ASSIGNED');
  stage('PAYMENT_PENDING', at('PLACED'), paid, LIMITS.payment);
  stage('RESTAURANT_SLOW_TO_ACCEPT', paid, at('ACCEPTED'), LIMITS.accept);
  stage('KITCHEN_SLOW', at('ACCEPTED'), ready, LIMITS.kitchen);
  stage('NO_RIDER_AVAILABLE', ready, assigned, LIMITS.assign);
  if (assigned !== null) stage('RIDER_SLOW_TO_PICKUP', Math.max(assigned, ready ?? 0), at('PICKED_UP'), LIMITS.pickup);
  stage('SLOW_DELIVERY', at('PICKED_UP'), at('DELIVERED'), LIMITS.transit);
  const active = !['DELIVERED', 'CANCELLED'].includes(order.status);
  if (active && order.rider_id && !rider?.online) reasons.push('RIDER_OFFLINE');
  return { delayed: reasons.length > 0, reasons };
}
