import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

if (process.env.FRESHNESS_CANARY_ACK !== 'reserved-staging-canary') {
  throw new Error('Set FRESHNESS_CANARY_ACK=reserved-staging-canary only after confirming the target date/region is a disposable staging canary.');
}
if (process.env.BENCHMARK_STAGE_ACK !== 'staging-only') {
  throw new Error('Freshness writes require BENCHMARK_STAGE_ACK=staging-only.');
}

const baselineUrl = process.env.BASELINE_URL?.replace(/\/$/, '');
const redisUrl = process.env.REDIS_ONLY_URL?.replace(/\/$/, '');
const fullUrl = process.env.FULL_OPTIMIZATION_URL?.replace(/\/$/, '');
const mutationOrigin = process.env.MUTATION_ORIGIN_URL?.replace(/\/$/, '');
const controlToken = process.env.BENCHMARK_CONTROL_TOKEN;
const schedulerToken = process.env.SCHEDULER_API_TOKEN;
const fixturePath = process.env.FRESHNESS_DATASET || 'benchmarks/datasets/freshness-canary.sample.json';
const edgeTtlSeconds = Number(process.env.EDGE_TTL_SECONDS || 300);

if (![baselineUrl, redisUrl, fullUrl, mutationOrigin, controlToken, schedulerToken].every(Boolean)) {
  throw new Error('Set BASELINE_URL, REDIS_ONLY_URL, FULL_OPTIMIZATION_URL, MUTATION_ORIGIN_URL, BENCHMARK_CONTROL_TOKEN, and SCHEDULER_API_TOKEN.');
}

const productionHosts = new Set([
  'xsmn-1.onrender.com',
  'xsmn-5jbi.onrender.com',
  'long-queen-5b3a.levanan1902006.workers.dev',
]);
const stagingHostAllowlist = new Set((process.env.STAGING_HOST_ALLOWLIST || '')
  .split(',').map((host) => host.trim().toLowerCase().replace(/\.$/, '')).filter(Boolean));
if (stagingHostAllowlist.size === 0) throw new Error('Set STAGING_HOST_ALLOWLIST before any staging freshness write.');
for (const value of [baselineUrl, redisUrl, fullUrl, mutationOrigin]) {
  const parsed = new URL(value);
  if (productionHosts.has(parsed.hostname.toLowerCase())) throw new Error('Production XSMN targets are blocked.');
  if (!stagingHostAllowlist.has(parsed.hostname.toLowerCase())) throw new Error('Freshness target host is not in STAGING_HOST_ALLOWLIST.');
  if (parsed.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(parsed.hostname)) {
    throw new Error('Non-local freshness targets must use HTTPS.');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || !['', '/'].includes(parsed.pathname)) {
    throw new Error('Target URLs must be clean origins without userinfo, path, query, or fragment.');
  }
}
if (new URL(mutationOrigin).host !== new URL(redisUrl).host) {
  throw new Error('MUTATION_ORIGIN_URL must share the Redis Only staging origin host.');
}

const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
if (!fixture.readPath || !fixture.writeBody || !fixture.expectedAfter) {
  throw new Error('Freshness fixture must define readPath, writeBody, and expectedAfter.');
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  }
  return value;
}

function matches(actual, expected) {
  if (expected === null || typeof expected !== 'object') return actual === expected;
  if (Array.isArray(expected)) return Array.isArray(actual) && expected.every((value, index) => matches(actual[index], value));
  return actual !== null && typeof actual === 'object'
    && Object.keys(expected).every((key) => Object.hasOwn(actual, key) && matches(actual[key], expected[key]));
}

async function request(base, route, options = {}) {
  const response = await fetch(`${base}${route}`, options);
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  if (!response.ok) throw new Error(`${options.method || 'GET'} ${route} returned HTTP ${response.status}: ${String(text).slice(0, 160)}`);
  return { response, body };
}

const started = performance.now();
const runId = `freshness-${Date.now()}`;
const cacheVariant = `${runId}`;
const edgeHeaders = { 'X-Benchmark-Cache-Variant': cacheVariant };

// Reset Redis, then prime both Redis and this run's unique staging edge key.
await request(mutationOrigin, '/api/benchmark/cache/reset', {
  method: 'POST',
  headers: { Authorization: `Bearer ${controlToken}` },
});
const referenceBefore = (await request(baselineUrl, fixture.readPath)).body;
const redisBefore = (await request(redisUrl, fixture.readPath)).body;
const fullBefore = (await request(fullUrl, fixture.readPath, { headers: edgeHeaders })).body;
if (JSON.stringify(stable(referenceBefore)) !== JSON.stringify(stable(redisBefore))) {
  throw new Error('Redis Only response did not match the baseline response before mutation.');
}
if (JSON.stringify(stable(referenceBefore)) !== JSON.stringify(stable(fullBefore))) {
  throw new Error('Full Optimization response did not match the baseline response before mutation.');
}
if (fixture.expectedBefore && !matches(referenceBefore, fixture.expectedBefore)) {
  throw new Error('Baseline response did not match expectedBefore; refusing to mutate a canary with an unexpected initial value.');
}

const write = await request(mutationOrigin, '/api/results', {
  method: 'PUT',
  headers: {
    Authorization: `Bearer ${schedulerToken}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify(fixture.writeBody),
});
if (fixture.expectedWriteStatus && write.response.status !== fixture.expectedWriteStatus) {
  throw new Error(`Canary write returned unexpected HTTP ${write.response.status}.`);
}

const redisAfterWrite = (await request(redisUrl, fixture.readPath)).body;
if (!matches(redisAfterWrite, fixture.expectedAfter)) {
  throw new Error('Redis Only response remained stale after the write invalidated Redis cache.');
}

// The Worker intentionally keeps the prior edge object until the configured TTL.
// Wait past it, then require both optimized paths to match the new expected data.
await new Promise((resolve) => setTimeout(resolve, edgeTtlSeconds * 1000 + 1500));
const baselineAfterTtl = (await request(baselineUrl, fixture.readPath)).body;
const redisAfterTtl = (await request(redisUrl, fixture.readPath)).body;
const fullAfterTtl = (await request(fullUrl, fixture.readPath, { headers: edgeHeaders })).body;
if (!matches(baselineAfterTtl, fixture.expectedAfter)) throw new Error('Baseline did not show the expected canary value after the write.');
if (!matches(redisAfterTtl, fixture.expectedAfter)) throw new Error('Redis Only returned a stale value after the edge TTL window.');
if (!matches(fullAfterTtl, fixture.expectedAfter)) throw new Error('Full Optimization returned a stale value beyond the configured edge TTL.');

const result = {
  verified: true,
  runId,
  edgeTtlSeconds,
  elapsedMs: Math.round(performance.now() - started),
  beforeMatchedBaseline: true,
  redisFreshImmediatelyAfterWrite: true,
  fullOptimizationFreshAfterTtl: true,
  canaryDate: fixture.writeBody.date,
  canaryRegion: fixture.writeBody.region,
};
const outputPath = path.resolve(process.env.FRESHNESS_RESULT_PATH || 'benchmarks/results/freshness-result.json');
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ...result, outputPath }));
