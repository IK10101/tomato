import Redis from 'ioredis';
import { config } from './config.js';

export const createRedis = (opts = {}) => {
  const client = new Redis(config.redisUrl, opts);
  client.on('error', (e) => console.error('redis error', e.message));
  return client;
};

export const redis = createRedis();
