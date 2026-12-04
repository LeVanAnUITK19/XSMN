import redis from './redis.js';
import { redisCacheBypassEnabled } from '../config/benchmark.js';
import { recordRedisCacheResult } from '../monitoring/benchmarkMetrics.js';

export async function readResultCache(key, route, req) {
  if (redisCacheBypassEnabled || req?.benchmarkRedisBypass === true) {
    recordRedisCacheResult(route, 'bypass');
    return { hit: false, value: undefined };
  }

  const cached = await redis.get(key);
  if (!cached) {
    recordRedisCacheResult(route, 'miss');
    return { hit: false, value: undefined };
  }

  recordRedisCacheResult(route, 'hit');
  return { hit: true, value: JSON.parse(cached) };
}

export async function writeResultCache(key, ttlSeconds, value, req) {
  if (redisCacheBypassEnabled || req?.benchmarkRedisBypass === true) return;
  await redis.setex(key, ttlSeconds, JSON.stringify(value));
}

export async function invalidateResultCache(pattern = 'results:*') {
  if (redisCacheBypassEnabled) return 0;

  let cursor = '0';
  let totalDeleted = 0;
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
    cursor = next;
    if (keys.length > 0) {
      await redis.del(...keys);
      totalDeleted += keys.length;
    }
  } while (cursor !== '0');
  return totalDeleted;
}
