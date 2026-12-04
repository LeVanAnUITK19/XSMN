import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const dataset = JSON.parse(open(__ENV.DATASET || './datasets/read-endpoints.sample.json'));
const baseUrl = (__ENV.BASE_URL || '').replace(/\/$/, '');
// For the Cloudflare scenario, scrape Prometheus from the origin directly.
// The Worker is only the measured API target and may not proxy /metrics.
const metricsBaseUrl = (__ENV.METRICS_BASE_URL || baseUrl).replace(/\/$/, '');
const metricPath = __ENV.METRICS_PATH || '/metrics';
const cacheVariant = __ENV.CACHE_VARIANT || '';
const warmCache = __ENV.CACHE_MODE === 'warm';
const metricsToken = __ENV.METRICS_TOKEN || '';
const targetMode = __ENV.BENCHMARK_TARGET_MODE || 'staging';
const benchmarkScenario = __ENV.BENCHMARK_SCENARIO || '';
const productionBypassToken = __ENV.BENCHMARK_PRODUCTION_TOKEN || '';
const productionAllowlist = new Set((__ENV.PRODUCTION_HOST_ALLOWLIST || '')
  .split(',').map((host) => host.trim().toLowerCase().replace(/\.$/, '')).filter(Boolean));
const stagingAllowlist = new Set((__ENV.STAGING_HOST_ALLOWLIST || '')
  .split(',').map((host) => host.trim().toLowerCase().replace(/\.$/, '')).filter(Boolean));

const apiRequests = new Counter('benchmark_api_requests');
const apiErrors = new Counter('benchmark_api_errors');
const apiErrorRate = new Rate('benchmark_api_error_rate');
const apiLatency = new Trend('benchmark_api_latency_ms', true);
const apiResponseBytes = new Counter('benchmark_api_response_bytes');
const backendRequests = new Counter('benchmark_backend_http_requests');
const backendResponseBytes = new Counter('benchmark_backend_response_bytes');
const edgeHits = new Counter('benchmark_edge_cache_hits');
const edgeMisses = new Counter('benchmark_edge_cache_misses');
const redisHits = new Counter('benchmark_redis_cache_hits');
const redisMisses = new Counter('benchmark_redis_cache_misses');
const redisBypasses = new Counter('benchmark_redis_cache_bypasses');
const mongoQueries = new Counter('benchmark_mongodb_queries');

const rps = Number(__ENV.RPS || 20);
const duration = __ENV.DURATION || '60s';
const durationMatch = duration.match(/^([\d.]+)(ms|s|m|h)$/);
const durationSeconds = durationMatch
  ? Number(durationMatch[1]) * { ms: 0.001, s: 1, m: 60, h: 3600 }[durationMatch[2]]
  : Number.POSITIVE_INFINITY;
const preAllocatedVUs = Number(__ENV.PREALLOCATED_VUS || Math.max(10, rps));
const maxVUs = Number(__ENV.MAX_VUS || Math.max(100, rps * 5));

if (!baseUrl) throw new Error('BASE_URL is required');
const baseUrlMatch = baseUrl.match(/^(https?):\/\/([^/?#]+)\/?$/i);
if (!baseUrlMatch || baseUrlMatch[2].includes('@')) {
  throw new Error('BASE_URL must be a clean HTTPS origin (or local HTTP origin) without credentials, path, query, or fragment.');
}
const protocol = baseUrlMatch[1].toLowerCase();
const authority = baseUrlMatch[2].toLowerCase();
const hostname = authority.startsWith('[')
  ? authority.slice(1, authority.indexOf(']'))
  : authority.replace(/:\d+$/, '');
const blockedHosts = new Set([
  'xsmn-1.onrender.com',
  'xsmn-5jbi.onrender.com',
  'long-queen-5b3a.levanan1902006.workers.dev',
]);
if (protocol !== 'https' && !['localhost', '127.0.0.1'].includes(hostname)) {
  throw new Error('BASE_URL must be a clean HTTPS origin (or local HTTP origin) without credentials, path, query, or fragment.');
}
if (targetMode === 'staging') {
  if (__ENV.BENCHMARK_STAGE_ACK !== 'staging-only') {
    throw new Error('Staging runs require BENCHMARK_STAGE_ACK=staging-only.');
  }
  if (!stagingAllowlist.has(hostname)) {
    throw new Error('Staging BASE_URL host must be explicitly listed in STAGING_HOST_ALLOWLIST.');
  }
  if (blockedHosts.has(hostname)) {
    throw new Error('Known production XSMN hosts are blocked in staging mode.');
  }
} else if (targetMode === 'production') {
  if (__ENV.ALLOW_PRODUCTION_BENCHMARK !== 'true') {
    throw new Error('Production is blocked unless ALLOW_PRODUCTION_BENCHMARK=true.');
  }
  if (!productionAllowlist.has(hostname)) {
    throw new Error('Production BASE_URL host must be explicitly listed in PRODUCTION_HOST_ALLOWLIST.');
  }
  if (!['baseline', 'redis-only', 'full-optimization'].includes(benchmarkScenario)) {
    throw new Error('Set BENCHMARK_SCENARIO to a known read-only production scenario.');
  }
  if (__ENV.CACHE_MODE !== 'warm') {
    throw new Error('Production supports warm-cache tests only; clearing production caches is not allowed.');
  }
  if (!Number.isFinite(rps) || rps < 1 || rps > 20 || durationSeconds < 1 || durationSeconds > 60) {
    throw new Error('Production load is capped at 1–20 requests/s and 1–60 seconds per trial.');
  }
  const productionPaths = new Set(['/api/results', '/api/results/', '/api/results/filter', '/api/results/filter-province']);
  for (const request of dataset.requests || []) {
    if (typeof request.path !== 'string' || request.path.startsWith('//')) {
      throw new Error('Production datasets must use relative result API paths.');
    }
    const pathOnly = request.path.split(/[?#]/, 1)[0];
    if (!request.path.startsWith('/') || !productionPaths.has(pathOnly)) {
      throw new Error(`Production dataset path is not allowlisted: ${request.path}`);
    }
  }
  if (benchmarkScenario === 'baseline' && !productionBypassToken) {
    throw new Error('Production Baseline requires BENCHMARK_PRODUCTION_TOKEN for the request-scoped Redis bypass.');
  }
} else {
  throw new Error('BENCHMARK_TARGET_MODE must be staging or production.');
}
if (!Array.isArray(dataset.requests) || dataset.requests.length === 0) {
  throw new Error('Dataset must contain a non-empty requests array');
}

export const options = {
  scenarios: {
    benchmark: {
      executor: 'constant-arrival-rate',
      rate: rps,
      timeUnit: '1s',
      duration,
      preAllocatedVUs,
      maxVUs,
    },
  },
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(50)', 'p(95)', 'p(99)'],
  thresholds: {
    http_req_failed: [{ threshold: 'rate==0', abortOnFail: true, delayAbortEval: '1s' }],
    benchmark_api_error_rate: [{ threshold: 'rate==0', abortOnFail: true, delayAbortEval: '1s' }],
    dropped_iterations: [{ threshold: 'count==0', abortOnFail: true, delayAbortEval: '1s' }],
  },
};

function apiHeaders() {
  const headers = { Accept: 'application/json' };
  if (targetMode === 'production' && benchmarkScenario === 'baseline') {
    headers['X-Benchmark-Redis-Bypass'] = 'true';
    headers.Authorization = `Bearer ${productionBypassToken}`;
  }
  if (cacheVariant && targetMode === 'staging') headers['X-Benchmark-Cache-Variant'] = cacheVariant;
  return headers;
}

function metricHeaders() {
  const headers = { Accept: 'text/plain' };
  if (metricsToken) headers.Authorization = `Bearer ${metricsToken}`;
  return headers;
}

function readCounter(text, metric, labelName, labelValue) {
  let total = 0;
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([^\s]+)\s+([0-9.eE+-]+)/);
    if (!match) continue;
    const [series] = match;
    const braceIndex = series.indexOf('{');
    const seriesName = braceIndex < 0 ? series : series.slice(0, braceIndex);
    if (seriesName !== metric) continue;
    const labels = braceIndex < 0 ? '' : series.slice(braceIndex + 1, -1);
    if (labelName && !labels.includes(`${labelName}="${labelValue}"`)) continue;
    total += Number(match[2]);
  }
  return total;
}

function readMetricsSnapshot() {
  const response = http.get(`${metricsBaseUrl}${metricPath}`, {
    headers: metricHeaders(),
    tags: { request_type: 'benchmark_metrics' },
    timeout: __ENV.METRICS_TIMEOUT || '10s',
  });
  if (response.status !== 200) {
    throw new Error(`Metrics scrape failed with HTTP ${response.status}`);
  }
  const body = String(response.body || '');
  const requiredMetricNames = [
    'http_requests_total',
    'http_request_duration_seconds_count',
    'http_response_bytes_total',
    'redis_cache_requests_total',
    'mongodb_queries_total',
    'process_start_time_seconds',
  ];
  const metricFamilies = body.split('\n');
  const absent = requiredMetricNames.filter((name) => {
    const family = name.endsWith('_count') ? name.slice(0, -'_count'.length) : name;
    return !metricFamilies.some((line) =>
      line.startsWith(`# HELP ${family} `) || line.startsWith(`# TYPE ${family} `));
  });
  if (absent.length) {
    throw new Error(`Required backend metrics are not deployed: ${absent.join(', ')}`);
  }
  return {
    backendRequests: readCounter(body, 'http_requests_total'),
    backendResponseBytes: readCounter(body, 'http_response_bytes_total'),
    redisHits: readCounter(body, 'redis_cache_requests_total', 'result', 'hit'),
    redisMisses: readCounter(body, 'redis_cache_requests_total', 'result', 'miss'),
    redisBypasses: readCounter(body, 'redis_cache_requests_total', 'result', 'bypass'),
    mongoQueries: readCounter(body, 'mongodb_queries_total'),
    processStartedAt: readCounter(body, 'process_start_time_seconds'),
  };
}

function utf8ByteLength(value) {
  return new TextEncoder().encode(value).length;
}

function validateResponse(response, request) {
  let body;
  try {
    body = JSON.parse(response.body);
  } catch {
    return false;
  }

  if (request.expectedTopLevel === 'array' && !Array.isArray(body)) return false;
  if (request.expectedTopLevel === 'object' && (body === null || Array.isArray(body) || typeof body !== 'object')) return false;

  for (const key of request.requiredKeys || []) {
    if (!Object.prototype.hasOwnProperty.call(body, key)) return false;
  }

  if (request.expected && !matchesExpected(body, request.expected)) return false;
  if (request.minArrayLength) {
    const actual = getPath(body, request.arrayPath || 'data');
    if (!Array.isArray(actual) || actual.length < request.minArrayLength) return false;
  }
  return true;
}

function matchesExpected(actual, expected) {
  if (expected === null || typeof expected !== 'object') return actual === expected;
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && expected.every((value, index) => matchesExpected(actual[index], value));
  }
  if (actual === null || typeof actual !== 'object') return false;
  return Object.keys(expected).every((key) =>
    Object.prototype.hasOwnProperty.call(actual, key) && matchesExpected(actual[key], expected[key]));
}

function getPath(value, path) {
  return path.split('.').reduce((current, key) => current?.[key], value);
}

export function setup() {
  // Fail before sending warm-up or measured requests if production counters are absent.
  readMetricsSnapshot();
  if (warmCache) {
    for (const request of dataset.requests) {
      const response = http.get(`${baseUrl}${request.path}`, {
        headers: apiHeaders(),
        tags: { request_type: 'benchmark_warmup' },
      });
      if (response.status !== (request.expectedStatus || 200) || !validateResponse(response, request)) {
        throw new Error(`Warm-up response failed validation: ${request.name || request.path}`);
      }
    }
  }

  // Capture after prewarming so only measured requests contribute to deltas.
  return { startMetrics: readMetricsSnapshot() };
}

export default function () {
  const request = dataset.requests[(__VU + __ITER - 1) % dataset.requests.length];
  const expectedStatus = request.expectedStatus || 200;
  const endpointName = request.name || request.path.split('?')[0];
  const response = http.get(`${baseUrl}${request.path}`, {
    headers: apiHeaders(),
    tags: { request_type: 'benchmark_api', endpoint: endpointName },
    timeout: __ENV.REQUEST_TIMEOUT || '30s',
  });

  const correct = check(response, {
    [`${endpointName}: status ${expectedStatus}`]: (res) => res.status === expectedStatus,
    [`${endpointName}: response schema`]: (res) =>
      res.status !== expectedStatus || validateResponse(res, request),
  });
  const isError = !correct;
  apiRequests.add(1);
  apiErrorRate.add(isError);
  if (isError) apiErrors.add(1);
  apiLatency.add(response.timings.duration);
  apiResponseBytes.add(response.body ? utf8ByteLength(response.body) : 0);

  const edgeStates = [
    response.headers['X-Benchmark-Edge-Cache'],
    response.headers['CF-Cache-Status'],
    response.headers['X-Cache'],
  ].flatMap((value) => (Array.isArray(value) ? value : String(value || '').split(',')))
    .map((value) => String(value).trim().toUpperCase()).filter(Boolean);
  if (edgeStates.includes('HIT')) edgeHits.add(1);
  else if (edgeStates.some((state) => ['MISS', 'EXPIRED', 'REVALIDATED'].includes(state))) edgeMisses.add(1);
}

export function teardown(data) {
  const endMetrics = readMetricsSnapshot();
  if (data.startMetrics.processStartedAt !== endMetrics.processStartedAt) {
    throw new Error('Render backend process restarted during the measured trial; discard this run.');
  }
  backendRequests.add(Math.max(0, endMetrics.backendRequests - data.startMetrics.backendRequests));
  backendResponseBytes.add(Math.max(0, endMetrics.backendResponseBytes - data.startMetrics.backendResponseBytes));
  redisHits.add(Math.max(0, endMetrics.redisHits - data.startMetrics.redisHits));
  redisMisses.add(Math.max(0, endMetrics.redisMisses - data.startMetrics.redisMisses));
  redisBypasses.add(Math.max(0, endMetrics.redisBypasses - data.startMetrics.redisBypasses));
  mongoQueries.add(Math.max(0, endMetrics.mongoQueries - data.startMetrics.mongoQueries));
}

export function handleSummary(data) {
  const outputPath = __ENV.SUMMARY_PATH || 'benchmarks/results/summary.json';
  return { [outputPath]: JSON.stringify(data, null, 2) };
}
