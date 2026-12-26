// Redis pub/sub fan-out, so tracking works with several app instances.
import { createRedis, redis } from './redis.js';

const listeners = new Map(); // channel -> Set<fn>
let subscriber;

export const publish = (channel, message) =>
  redis.publish(channel, JSON.stringify(message)).catch((e) => console.error('publish failed', e.message));

export async function subscribe(channel, fn) {
  if (!subscriber) {
    subscriber = createRedis();
    subscriber.on('message', (ch, raw) => {
      for (const listener of listeners.get(ch) ?? []) listener(JSON.parse(raw));
    });
  }
  let set = listeners.get(channel);
  if (!set) {
    listeners.set(channel, (set = new Set()));
    await subscriber.subscribe(channel);
  }
  set.add(fn);
  return () => {
    set.delete(fn);
    if (set.size === 0 && listeners.get(channel) === set) {
      listeners.delete(channel);
      subscriber.unsubscribe(channel).catch(() => {});
    }
  };
}

export const closeEvents = () => subscriber?.quit();
