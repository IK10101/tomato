import { buildApp } from './app.js';
import { config } from './config.js';
import { migrate, pool } from './db.js';
import { closeQueue } from './dispatch/queue.js';
import { startWorker } from './dispatch/worker.js';
import { closeEvents } from './events.js';
import { redis } from './redis.js';
import { seedAdmin } from './modules/accounts.js';

await migrate();
await seedAdmin();
const app = await buildApp();
// ROLE=api | worker | all (default) lets the two scale separately
const role = process.env.ROLE || 'all';
const stopWorker = role !== 'api' ? startWorker() : null;
if (role !== 'worker') await app.listen({ port: config.port, host: '0.0.0.0' });
console.log(`tomato-live started (role=${role}, port=${config.port})`);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await app.close();
    await stopWorker?.();
    await closeQueue();
    await closeEvents();
    await redis.quit();
    await pool.end();
    process.exit(0);
  });
}
