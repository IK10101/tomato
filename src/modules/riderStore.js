// Locations live only in Redis: one GEO set (position) and one sorted set (last seen).
// A ping never touches Postgres.
import { config } from '../config.js';
import { redis } from '../redis.js';
import { publish } from '../events.js';

const GEO = 'riders:geo';
const SEEN = 'riders:seen';

redis.defineCommand('pruneRiders', {
  numberOfKeys: 2,
  lua: `
    local stale = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1], 'LIMIT', 0, 1000)
    for _, id in ipairs(stale) do
      redis.call('ZREM', KEYS[1], id)
      redis.call('ZREM', KEYS[2], id)
    end
    return #stale`,
});

export async function savePing(riderId, lat, lng) {
  const at = Date.now();
  await redis.multi().geoadd(GEO, lng, lat, riderId).zadd(SEEN, at, riderId).exec();
  await publish(`rider:${riderId}`, { type: 'location', rider_id: riderId, lat, lng, at });
}

export async function getLocation(riderId) {
  const [pos, seen] = await Promise.all([redis.geopos(GEO, riderId), redis.zscore(SEEN, riderId)]);
  if (!pos[0] || !seen) return null;
  return {
    lat: Number(pos[0][1]),
    lng: Number(pos[0][0]),
    at: Number(seen),
    online: Date.now() - Number(seen) < config.riderOfflineMs,
  };
}

export async function nearbyRiders({ lat, lng }, radiusKm, limit = 200) {
  const found = await redis.geosearch(
    GEO, 'FROMLONLAT', lng, lat, 'BYRADIUS', radiusKm, 'km', 'ASC', 'COUNT', limit, 'WITHDIST',
  );
  if (!found.length) return [];
  const seen = await redis.zmscore(SEEN, ...found.map(([id]) => id));
  const cutoff = Date.now() - config.riderOfflineMs;
  return found
    .map(([riderId, km], i) => ({ riderId, distanceM: Number(km) * 1000, seen: Number(seen[i] ?? 0) }))
    .filter((r) => r.seen > cutoff);
}

export const pruneOffline = () => redis.pruneRiders(GEO, SEEN, Date.now() - config.riderOfflineMs);
