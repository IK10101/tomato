const env = process.env;
const num = (name, fallback) => (env[name] !== undefined && env[name] !== '' ? Number(env[name]) : fallback);
const production = env.NODE_ENV === 'production';

if (production && !env.JWT_SECRET) throw new Error('JWT_SECRET is required in production');

export const config = {
  port: num('PORT', 3000),
  databaseUrl: env.DATABASE_URL || 'postgres://tomato:tomato@localhost:5432/tomato',
  redisUrl: env.REDIS_URL || 'redis://localhost:6379',
  jwtSecret: env.JWT_SECRET || 'dev-only-secret',
  webhookSecret: env.PAYMENT_WEBHOOK_SECRET || 'whsec_aiopen_r2_test',
  webhookToleranceSec: num('WEBHOOK_TOLERANCE_SEC', 300),
  enableEval: env.ENABLE_EVAL === 'true',
  adminEmail: env.ADMIN_EMAIL,
  adminPassword: env.ADMIN_PASSWORD,
  anthropicKey: env.ANTHROPIC_API_KEY,
  anthropicModel: env.ANTHROPIC_MODEL || 'claude-haiku-5-5',
  offerTtlMs: num('OFFER_TTL_MS', 30_000),
  riderOfflineMs: num('RIDER_OFFLINE_MS', 60_000),
  radiusKm: num('DISPATCH_RADIUS_KM', 5),
  surgeRadiusKm: num('SURGE_RADIUS_KM', 8),
  reofferCooldownMs: num('REOFFER_COOLDOWN_MS', 120_000),
  sweepMs: num('SWEEP_MS', 2000),
  workerConcurrency: num('WORKER_CONCURRENCY', 10),
  riderSpeedMps: num('RIDER_SPEED_MPS', 5),
  rateLimitPerMin: num('RATE_LIMIT_PER_MIN', 1200),
  logLevel: env.LOG_LEVEL || 'warn',
};
