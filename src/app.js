import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { bearer, verifyToken } from './auth.js';
import { config } from './config.js';
import { query } from './db.js';
import { installErrorHandling } from './errors.js';
import { redis } from './redis.js';
import accounts from './modules/accounts.js';
import admin from './modules/admin.js';
import orders from './modules/orders.js';
import payments from './modules/payments.js';
import riders from './modules/riders.js';
import support from './modules/support.js';
import tracking from './modules/tracking.js';

export async function buildApp() {
  const app = Fastify({ logger: { level: config.logLevel }, trustProxy: true, bodyLimit: 64 * 1024 });
  installErrorHandling(app);
  await app.register(cors);
  await app.register(swagger, {
    openapi: {
      info: { title: 'Tomato Live', version: '1.0.0', description: 'Order dispatch and live tracking API' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });
  // per user when authenticated (100 simulated riders may share one IP), per IP otherwise
  await app.register(rateLimit, {
    max: config.rateLimitPerMin,
    timeWindow: '1 minute',
    redis,
    keyGenerator: (req) => verifyToken(bearer(req) ?? '')?.sub ?? req.ip,
  });

  app.get('/health', { config: { rateLimit: false } }, async () => {
    await Promise.all([query('SELECT 1'), redis.ping()]);
    return { ok: true };
  });

  for (const routes of [accounts, orders, riders, tracking, payments, support, admin]) await app.register(routes);
  return app;
}
