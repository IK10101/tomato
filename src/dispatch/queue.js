import { Queue } from 'bullmq';
import { createRedis } from '../redis.js';

export const QUEUE = 'dispatch';
const connection = createRedis({ maxRetriesPerRequest: null });
export const queue = new Queue(QUEUE, { connection });

const opts = { removeOnComplete: true, removeOnFail: true };

// A lost or failed enqueue is not fatal: the sweeper finds unassigned READY orders.
const safeAdd = (name, data, extra) =>
  queue.add(name, data, { ...opts, ...extra }).catch((e) => console.error('enqueue failed', e.message));

export const enqueueDispatch = (orderId) => safeAdd('dispatch', { orderId }, { jobId: `dispatch-${orderId}` });
export const enqueueExpiry = (offerId, delay) =>
  safeAdd('expire', { offerId }, { delay, jobId: `expire-${offerId}` });

export async function closeQueue() {
  await queue.close();
  await connection.quit();
}
