import Redis from 'ioredis';
import dotenv from 'dotenv';
import { redisCacheBypassEnabled } from '../config/benchmark.js';

dotenv.config();

// Enable TLS only for Upstash cloud (rediss://) — not for local Redis (redis://)
const isTLS = process.env.REDIS_URL?.startsWith('rediss://');
// Baseline benchmarking must not open a Redis connection. This mock is active
// only when BENCHMARK_ENV=staging and BENCHMARK_BYPASS_REDIS=true.
const redis = redisCacheBypassEnabled
  ? {
      get: async () => null,
      setex: async () => 'OK',
      scan: async () => ['0', []],
      del: async () => 0,
    }
  : new Redis(process.env.REDIS_URL, isTLS ? { tls: {} } : {});

if (!redisCacheBypassEnabled) {
  redis.on('connect', () => console.log('Redis connected'));
  redis.on('error', (err) => console.error('Redis error:', err));
}

export default redis;
