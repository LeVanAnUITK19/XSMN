import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportPath = path.join(projectRoot, 'benchmarks', 'PERFORMANCE_REPORT.md');
const runDir = process.argv[2] ? path.resolve(process.argv[2]) : null;
const writeText = (file, value) => fs.writeFileSync(file, value);
const median = (values) => {
  const data = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!data.length) return null;
  const middle = Math.floor(data.length / 2);
  return data.length % 2 ? data[middle] : (data[middle - 1] + data[middle]) / 2;
};
const format = (value, digits = 1) => Number.isFinite(value)
  ? value.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits })
  : '—';
const percent = (value) => Number.isFinite(value) ? `${format(value * 100, 2)}%` : '—';
const improve = (base, next) => Number.isFinite(base) && Number.isFinite(next) && base !== 0 ? (base - next) / base : null;
const metricValues = (summary, name) => summary?.metrics?.[name]?.values || {};
const count = (summary, name) => Number(metricValues(summary, name).count) || 0;
const trend = (summary, name, key, fallback) => {
  const values = metricValues(summary, name);
  const value = Number(values[key] ?? values[fallback]);
  return Number.isFinite(value) ? value : null;
};
const secondsFrom = (duration) => {
  const match = String(duration).match(/^([\d.]+)(ms|s|m|h)$/);
  return match ? Number(match[1]) * { ms: 0.001, s: 1, m: 60, h: 3600 }[match[2]] : 60;
};

function pendingReport(message = 'No complete benchmark run is available yet.') {
  writeText(reportPath, `# XSMN backend performance benchmark\n\n` +
    `## Status\n\n${message} No performance improvements or CV claims have been fabricated.\n\n` +
    `## Measurement requirements\n\n` +
    `- Compare Baseline, Redis Only, and Full Optimization with one dataset, matching Render plan/region/instance count, and at least three repetitions per scenario, cache state, and request-rate profile.\n` +
    `- Staging can measure both cold and warm caches. Production mode is warm-only and never resets Redis or Cloudflare caches.\n` +
    `- Production Baseline requires the request-scoped Redis bypass to be explicitly enabled after deployment, with a temporary token and exact hostname allowlist.\n` +
    `- Cold-cache freshness writes are not run against production; use the reserved disposable staging canary documented in README.md.\n\n` +
    `## Limits on current evidence\n\n` +
    `Live read-only probes are described separately from benchmark measurements in this report. They do not establish load performance, cache hit rates, or production quotas.\n`);
}

function readRun(file, scenario, cacheMode, rate, duration) {
  const summary = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    scenario, cacheMode, rate, duration,
    requests: count(summary, 'benchmark_api_requests'),
    errors: count(summary, 'benchmark_api_errors'),
    avgMs: trend(summary, 'benchmark_api_latency_ms', 'avg'),
    p50Ms: trend(summary, 'benchmark_api_latency_ms', 'p(50)', 'med'),
    p95Ms: trend(summary, 'benchmark_api_latency_ms', 'p(95)'),
    p99Ms: trend(summary, 'benchmark_api_latency_ms', 'p(99)'),
    errorRate: trend(summary, 'benchmark_api_error_rate', 'rate'),
    responseBytes: count(summary, 'benchmark_api_response_bytes'),
    backendRequests: count(summary, 'benchmark_backend_http_requests'),
    backendBytes: count(summary, 'benchmark_backend_response_bytes'),
    redisHits: count(summary, 'benchmark_redis_cache_hits'),
    redisMisses: count(summary, 'benchmark_redis_cache_misses'),
    redisBypasses: count(summary, 'benchmark_redis_cache_bypasses'),
    mongoQueries: count(summary, 'benchmark_mongodb_queries'),
    edgeHits: count(summary, 'benchmark_edge_cache_hits'),
    edgeMisses: count(summary, 'benchmark_edge_cache_misses'),
  };
}

function summarize(rows, rate, cacheMode, duration) {
  const field = (name) => median(rows.map((row) => row[name]));
  const hits = field('redisHits');
  const misses = field('redisMisses');
  const edgeHits = field('edgeHits');
  const edgeMisses = field('edgeMisses');
  return {
    rate, cacheMode, duration, repetitions: rows.length,
    requests: field('requests'), errors: field('errors'),
    avgMs: field('avgMs'), p50Ms: field('p50Ms'), p95Ms: field('p95Ms'), p99Ms: field('p99Ms'),
    errorRate: field('errorRate'), responseBytes: field('responseBytes'),
    payloadBytesPerSecond: Number.isFinite(field('responseBytes')) ? field('responseBytes') / secondsFrom(duration) : null,
    backendRequests: field('backendRequests'), backendBytes: field('backendBytes'),
    backendBytesPerSecond: Number.isFinite(field('backendBytes')) ? field('backendBytes') / secondsFrom(duration) : null,
    mongoQueries: field('mongoQueries'), redisHits: hits, redisMisses: misses,
    redisBypasses: field('redisBypasses'), redisHitRate: hits + misses > 0 ? hits / (hits + misses) : null,
    edgeHits, edgeMisses, edgeHitRate: edgeHits + edgeMisses > 0 ? edgeHits / (edgeHits + edgeMisses) : null,
  };
}

function writeChart(rows, states, rate, destination) {
  const scenarios = [
    ['baseline', 'Baseline', '#738094'],
    ['redis-only', 'Redis Only', '#2684ff'],
    ['full-optimization', 'Full Optimization', '#28a36a'],
  ];
  const chartRows = scenarios.flatMap(([scenario, label, color]) =>
    states.map((state) => ({ scenario, label, color, state, row: rows.get(`${rate}:${scenario}:${state}`) })));
  const left = 75;
  const top = 52;
  const bottom = 285;
  const chartHeight = bottom - top;
  const max = Math.max(1, ...chartRows.map(({ row }) => row?.p95Ms || 0));
  const width = Math.max(640, 150 + chartRows.length * 120);
  const parts = chartRows.map(({ label, color, state, row }, index) => {
    const x = left + index * 120;
    const height = row?.p95Ms ? row.p95Ms / max * chartHeight : 0;
    const y = bottom - height;
    return `<rect x="${x}" y="${y}" width="70" height="${height}" rx="5" fill="${color}" opacity="${state === 'cold' ? '0.62' : '1'}"/><text x="${x + 35}" y="${y - 7}" text-anchor="middle" font-size="11" fill="#263247">${format(row?.p95Ms, 0)} ms</text><text x="${x + 35}" y="${bottom + 18}" text-anchor="middle" font-size="10" fill="#4d5a6b">${state}</text><text x="${x + 35}" y="${bottom + 38}" text-anchor="middle" font-size="10" fill="#263247">${label}</text>`;
  }).join('');
  const grid = [0, 0.25, 0.5, 0.75, 1].map((fraction) => {
    const y = bottom - fraction * chartHeight;
    return `<line x1="${left - 10}" y1="${y}" x2="${width - 20}" y2="${y}" stroke="#e5e9ef"/><text x="${left - 18}" y="${y + 4}" text-anchor="end" font-size="10" fill="#607086">${format(max * fraction, 0)}</text>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="365" viewBox="0 0 ${width} 365"><rect width="100%" height="100%" rx="12" fill="white"/><text x="${width / 2}" y="25" text-anchor="middle" font-family="Arial" font-size="18" font-weight="700" fill="#1e293b">Median P95 latency at ${rate} requests/s</text><text x="22" y="170" transform="rotate(-90 22 170)" text-anchor="middle" font-family="Arial" font-size="12" fill="#4d5a6b">Milliseconds</text>${grid}${parts}</svg>`;
  writeText(destination, svg);
}

if (!runDir || !fs.existsSync(runDir)) {
  pendingReport();
  process.exit(0);
}

const configPath = path.join(runDir, 'config.json');
const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {};
const profiles = config?.workload?.loadProfiles || [{ requestRatePerSecond: config?.workload?.requestRatePerSecond || 20, duration: config?.workload?.duration || '60s' }];
const states = config?.workload?.cacheStates || ['cold', 'warm'];
const expectedReps = Math.max(3, Number(config?.workload?.repetitionsPerCell || 3));
const files = fs.readdirSync(runDir).filter((name) => name.endsWith('.json') && !name.endsWith('.readiness.json') && name !== 'config.json');
const rawRows = [];
for (const name of files) {
  const match = name.match(/^(baseline|redis-only|full-optimization)-(cold|warm)-r(\d+)-(\d+)\.json$/);
  if (!match) continue;
  const [, scenario, cacheMode, rate, repetition] = match;
  const profile = profiles.find((item) => Number(item.requestRatePerSecond) === Number(rate));
  if (!profile || !states.includes(cacheMode)) continue;
  rawRows.push({ ...readRun(path.join(runDir, name), scenario, cacheMode, Number(rate), profile.duration), repetition: Number(repetition) });
}
if (!rawRows.length) {
  pendingReport('No k6 summaries matching the configured run profiles were found.');
  process.exit(0);
}

const groups = new Map();
for (const profile of profiles) {
  const rate = Number(profile.requestRatePerSecond);
  for (const scenario of ['baseline', 'redis-only', 'full-optimization']) {
    for (const cacheMode of states) {
      const key = `${rate}:${scenario}:${cacheMode}`;
      const rows = rawRows.filter((row) => row.rate === rate && row.scenario === scenario && row.cacheMode === cacheMode);
      groups.set(key, summarize(rows, rate, cacheMode, profile.duration));
    }
  }
}

const missing = [...groups.entries()].filter(([, row]) => row.repetitions < expectedReps || !Number.isFinite(row.p95Ms)).map(([key]) => key);
const allRequiredMetrics = [...groups.values()].every((row) =>
  ['requests', 'backendRequests', 'backendBytes', 'avgMs', 'p50Ms', 'p95Ms', 'p99Ms', 'errorRate', 'mongoQueries', 'responseBytes'].every((field) => Number.isFinite(row[field])))
  && [...groups.values()].filter((row) => row.cacheMode === 'warm' && row.rate).every((row) => Number.isFinite(row.rate))
  && profiles.every((profile) => Number.isFinite(groups.get(`${profile.requestRatePerSecond}:redis-only:warm`)?.redisHitRate))
  && profiles.every((profile) => Number.isFinite(groups.get(`${profile.requestRatePerSecond}:full-optimization:warm`)?.edgeHitRate));
const scenarioChecks = [];
for (const profile of profiles) {
  const rate = Number(profile.requestRatePerSecond);
  for (const cacheMode of states) {
    if (groups.get(`${rate}:baseline:${cacheMode}`).redisBypasses < 1) scenarioChecks.push(`${rate} RPS baseline/${cacheMode} reported no Redis bypass`);
    const redisOnly = groups.get(`${rate}:redis-only:${cacheMode}`);
    if (redisOnly.redisHits + redisOnly.redisMisses < 1) scenarioChecks.push(`${rate} RPS Redis Only/${cacheMode} reported no Redis lookups`);
    const full = groups.get(`${rate}:full-optimization:${cacheMode}`);
    if (full.edgeHits + full.edgeMisses < 1) scenarioChecks.push(`${rate} RPS Full Optimization/${cacheMode} reported no edge status`);
  }
}

if (missing.length || !allRequiredMetrics || scenarioChecks.length) {
  const lines = rawRows.map((row) => `- ${row.rate} RPS, ${row.scenario} / ${row.cacheMode}, repetition ${row.repetition}: ${format(row.p95Ms)} ms P95 from ${format(row.requests, 0)} requests`).join('\n');
  writeText(reportPath, `# XSMN backend performance benchmark\n\n` +
    `## Status\n\nIncomplete: each configured rate/scenario/cache-state cell needs ${expectedReps} repetitions and all required backend metrics before improvement percentages or CV bullets can be generated.\n\n` +
    `Run directory: results/${path.basename(runDir)}/\n\n` +
    `### Measured runs so far\n\n${lines}\n\n` +
    `Missing cells: ${missing.join(', ') || 'none'}\n\nMetric/configuration checks: ${scenarioChecks.join('; ') || (allRequiredMetrics ? 'passed' : 'required metrics missing')}\n`);
  process.exit(0);
}

const resultRows = [...groups.values()];
const table = resultRows.map((row) => `| ${row.rate} | ${row.cacheMode} | ${row.scenario} | ${row.repetitions} | ${format(row.requests, 0)} | ${format(row.avgMs)} | ${format(row.p50Ms)} | ${format(row.p95Ms)} | ${format(row.p99Ms)} | ${percent(row.errorRate)} | ${format(row.mongoQueries, 0)} | ${percent(row.redisHitRate)} | ${percent(row.edgeHitRate)} | ${format(row.payloadBytesPerSecond, 0)} | ${format(row.backendBytesPerSecond, 0)} |`).join('\n');
const improvementRows = [];
for (const profile of profiles) {
  const rate = Number(profile.requestRatePerSecond);
  for (const cacheMode of states) {
    const base = groups.get(`${rate}:baseline:${cacheMode}`);
    const redis = groups.get(`${rate}:redis-only:${cacheMode}`);
    const full = groups.get(`${rate}:full-optimization:${cacheMode}`);
    improvementRows.push(`| ${rate} | ${cacheMode} | ${percent(improve(base.p95Ms, redis.p95Ms))} | ${percent(improve(base.p95Ms, full.p95Ms))} | ${percent(improve(base.mongoQueries, redis.mongoQueries))} | ${percent(improve(base.mongoQueries, full.mongoQueries))} |`);
  }
}

const chartLinks = profiles.map((profile) => {
  const rate = Number(profile.requestRatePerSecond);
  const chartName = `performance-comparison-${rate}rps.svg`;
  writeChart(groups, states, rate, path.join(runDir, chartName));
  return `![Median P95 API latency at ${rate} requests/s](results/${path.basename(runDir)}/${chartName})`;
}).join('\n\n');
const csv = ['request_rate,cache_state,scenario,repetitions,client_requests,origin_requests,avg_ms,p50_ms,p95_ms,p99_ms,error_rate,mongodb_queries,redis_hit_rate,edge_hit_rate,response_payload_bytes_per_second,compressed_origin_bytes_per_second',
  ...resultRows.map((row) => [row.rate, row.cacheMode, row.scenario, row.repetitions, row.requests, row.backendRequests, row.avgMs, row.p50Ms, row.p95Ms, row.p99Ms, row.errorRate, row.mongoQueries, row.redisHitRate, row.edgeHitRate, row.payloadBytesPerSecond, row.backendBytesPerSecond].join(','))].join('\n');
writeText(path.join(runDir, 'comparison.csv'), `${csv}\n`);

const readiness = fs.readdirSync(runDir).filter((name) => name.endsWith('.readiness.json')).map((name) => {
  try { return Number(JSON.parse(fs.readFileSync(path.join(runDir, name), 'utf8')).elapsedMs); } catch { return null; }
});
const readinessMedian = median(readiness);
let freshnessNote = 'No write-based freshness canary result is attached.';
const freshnessFile = path.join(runDir, 'freshness.json');
if (fs.existsSync(freshnessFile)) {
  const freshness = JSON.parse(fs.readFileSync(freshnessFile, 'utf8'));
  freshnessNote = freshness.verified
    ? `Verified staging canary freshness: Redis was fresh immediately after update and Full Optimization returned the expected value after ${freshness.edgeTtlSeconds}s edge TTL.`
    : 'A freshness canary result is present but is not marked verified.';
}

const preferredProfile = profiles.find((profile) => Number(profile.requestRatePerSecond) === Math.max(...profiles.map((item) => Number(item.requestRatePerSecond))));
const cvState = states.includes('warm') ? 'warm' : states[0];
const cvRate = Number(preferredProfile.requestRatePerSecond);
const cvBase = groups.get(`${cvRate}:baseline:${cvState}`);
const cvRedis = groups.get(`${cvRate}:redis-only:${cvState}`);
const cvFull = groups.get(`${cvRate}:full-optimization:${cvState}`);
const latencyChange = improve(cvBase.p95Ms, cvFull.p95Ms);
const queryChange = improve(cvBase.mongoQueries, cvRedis.mongoQueries);
const latencyWording = Number.isFinite(latencyChange)
  ? latencyChange >= 0 ? `Reduced median P95 API latency by ${percent(latencyChange)}` : `Measured ${percent(-latencyChange)} higher median P95 API latency`
  : 'Measured median P95 API latency';
const queryWording = Number.isFinite(queryChange)
  ? queryChange >= 0 ? `Reduced measured MongoDB queries per run by ${percent(queryChange)}` : `Measured ${percent(-queryChange)} higher MongoDB query volume`
  : 'Measured MongoDB query volume';
const cvBullets = [
  `- ${latencyWording} (${format(cvBase.p95Ms)} ms Baseline to ${format(cvFull.p95Ms)} ms Full Optimization) at ${cvRate} requests/s across ${format(cvFull.requests * expectedReps, 0)} measured requests.`,
  `- ${queryWording} (${format(cvBase.mongoQueries, 0)} Baseline to ${format(cvRedis.mongoQueries, 0)} Redis Only) at ${cvRate} requests/s over ${expectedReps} ${cvState}-cache repetitions.`,
  `- Recorded ${format(cvFull.edgeHits, 0)} Cloudflare edge hits from ${format(cvFull.edgeHits + cvFull.edgeMisses, 0)} observed cache responses (${percent(cvFull.edgeHitRate)} hit rate) with ${percent(cvFull.errorRate)} API errors at ${cvRate} requests/s.`,
].join('\n');

const targetLabel = config.targetMode === 'production' ? 'Production' : 'Staging';
const profilesText = profiles.map((profile) => `${profile.requestRatePerSecond} requests/s for ${profile.duration}`).join(', ');
const targetConfig = config.targets || config.stagingTargets || {};
const report = `# XSMN backend performance benchmark\n\n` +
  `## Status\n\nMeasured from ${rawRows.length} k6 runs on ${targetLabel}, with ${expectedReps} repetitions for every configured scenario/cache-state/rate cell. Values below are medians across repetitions.\n\n` +
  `## Configuration\n\n` +
  `- Targets: Baseline ${targetConfig.baseline || 'unknown'}, Redis Only ${targetConfig.redisOnly || 'unknown'}, Full Optimization ${targetConfig.fullOptimization || 'unknown'}.\n` +
  `- Workload: ${profilesText}; cache states ${states.join(', ')}; dataset ${config?.workload?.datasetFile || 'unknown'} (SHA-256 ${config?.workload?.datasetSha256 || 'unknown'}).\n` +
  `${config.targetMode === 'production' ? `- Estimated total HTTP requests: ${config.estimatedTotalHttpRequests}; fixed runner cap: 20,000.\n` : ''}` +
  `- Render plan/region/instance count: ${config?.render?.plan || 'unspecified'} / ${config?.render?.region || 'unspecified'} / ${config?.render?.instanceCount || 'unknown'}. Backend commit ${config?.render?.appCommit || 'unknown'}; MongoDB snapshot ${config?.render?.mongoDatasetId || 'unknown'}; k6 runner region ${config?.render?.runnerRegion || 'unknown'}.\n` +
  `- TTLs: Redis all-results ${config?.ttlSeconds?.redisAllResults ?? 'unknown'}s, Redis filters ${config?.ttlSeconds?.redisFilter ?? 'unknown'}s, dated filters ${config?.ttlSeconds?.redisDatedFilter ?? 'unknown'}s, Cloudflare edge ${config?.ttlSeconds?.cloudflareEdge ?? 'unknown'}s.\n` +
  `- Median Render readiness probe: ${format(readinessMedian, 0)} ms across ${readiness.filter(Number.isFinite).length} probes; separate from measured request latency.\n\n` +
  `## Results\n\n` +
  `| RPS | Cache state | Scenario | Repetitions | Client reqs/run | Avg ms | P50 ms | P95 ms | P99 ms | Error rate | Mongo queries/run | Redis hit rate | Edge hit rate | Payload B/s | Compressed origin B/s |\n|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n${table}\n\n` +
  `### Improvement vs Baseline\n\n| RPS | Cache state | P95 Redis | P95 Full | Mongo queries reduced, Redis | Mongo queries reduced, Full |\n|---:|---|---:|---:|---:|---:|\n${improvementRows.join('\n')}\n\n` +
  `${chartLinks}\n\n` +
  `Raw summaries and CSV: results/${path.basename(runDir)}/.\n\n` +
  `## Correctness and freshness\n\nEvery measured GET response was checked for the expected HTTP status, JSON type, required keys, and configured expected fields. ${freshnessNote} Read-only production runs cannot verify behavior immediately after a lottery update.\n\n` +
  `## Limitations\n\n` +
  `- Prometheus counters are process-local; each scenario used one Render instance. Unrelated requests during a run can affect backend counter deltas.\n` +
  `- Cloudflare Worker cache entries are data-center-local; edge hit rate depends on runner location. A zero edge hit rate is reported as measured, not treated as a cache hit.\n` +
  `- Production runs use warm-cache state only and never purge/reset caches. Cold-cache comparisons and write-based freshness checks require isolated staging.\n` +
  `- Payload bandwidth is UTF-8 JSON bytes/s at the k6 client, excluding headers and TLS. Compressed origin response bytes/s are measured separately.\n` +
  `- Results apply only to the recorded dataset, request mix, plans, regions, and service configuration.\n\n` +
  `## CV bullets\n\n${cvBullets}\n`;
writeText(reportPath, report);
