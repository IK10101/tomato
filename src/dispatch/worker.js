import { Worker } from 'bullmq';
import { config } from '../config.js';
import { createRedis } from '../redis.js';
import { pruneOffline } from '../modules/riderStore.js';
import { dispatchOrder, expireOffer, sweep } from './engine.js';
import { QUEUE } from './queue.js';

export function startWorker() {
  const connection = createRedis({ maxRetriesPerRequest: null });
  const worker = new Worker(
    QUEUE,
    async (job) => {
      if (job.name === 'dispatch') await dispatchOrder(job.data.orderId);
      if (job.name === 'expire') await expireOffer(job.data.offerId);
    },
    { connection, concurrency: config.workerConcurrency },
  );
  worker.on('failed', (job, e) => console.error('job failed', job?.name, e.message));
  worker.on('error', (e) => console.error('worker error', e.message));

  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await pruneOffline();
      await sweep();
    } catch (e) {
      console.error('sweep failed', e.message);
    } finally {
      running = false;
    }
  }, config.sweepMs);

  return async () => {
    clearInterval(timer);
    await worker.close();
    await connection.quit();
  };
}
