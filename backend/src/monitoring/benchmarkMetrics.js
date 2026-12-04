import client from 'prom-client';
import register from './metrics.js';

export const redisCacheRequestsTotal = new client.Counter({
  name: 'redis_cache_requests_total',
  help: 'Redis cache lookups by route and outcome',
  labelNames: ['route', 'result'],
  registers: [register],
});

export const mongodbQueriesTotal = new client.Counter({
  name: 'mongodb_queries_total',
  help: 'MongoDB queries issued by the API',
  labelNames: ['operation'],
  registers: [register],
});

export function recordRedisCacheResult(route, result) {
  redisCacheRequestsTotal.inc({ route, result });
}

export function recordMongoQuery(operation) {
  mongodbQueriesTotal.inc({ operation });
}
