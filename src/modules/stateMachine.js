import { conflict, forbidden } from '../errors.js';

// from -> to -> roles allowed to make that move (admin may make any legal move)
export const TRANSITIONS = {
  PLACED: { ACCEPTED: ['restaurant'], CANCELLED: ['customer', 'restaurant'] },
  ACCEPTED: { READY: ['restaurant'], CANCELLED: ['restaurant'] },
  READY: { PICKED_UP: ['rider'], CANCELLED: ['restaurant'] },
  PICKED_UP: { DELIVERED: ['rider'] },
  DELIVERED: {},
  CANCELLED: {},
};
export const STATUSES = Object.keys(TRANSITIONS);

export function checkTransition(user, order, to) {
  const roles = TRANSITIONS[order.status][to];
  if (!roles) throw conflict('ILLEGAL_TRANSITION', `Cannot move an order from ${order.status} to ${to}`);
  if (user.role !== 'admin' && !roles.includes(user.role)) {
    throw forbidden(`A ${user.role} cannot move this order to ${to}`);
  }
}
