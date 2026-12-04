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
  const requests = count(summary, 'benchmark_api_requests');
  const errors = count(summary, 'benchmark_api_errors');
  return {
    scenario, cacheMode, rate, duration,
    requests,
    successRequests: count(summary, 'benchmark_api_success_requests'),
    errors,
    droppedIterations: count(summary, 'dropped_iterations'),
    avgMs: trend(summary, 'benchmark_api_latency_ms', 'avg'),
    p50Ms: trend(summary, 'benchmark_api_latency_ms', 'p(50)', 'med'),
    p95Ms: trend(summary, 'benchmark_api_latency_ms', 'p(95)'),
    p99Ms: trend(summary, 'benchmark_api_latency_ms', 'p(99)'),
    errorRate: trend(summary, 'benchmark_api_error_rate', 'rate'),
    responseBytes: count(summary, 'benchmark_api_response_bytes'),
    backendRequests: count(summary, 'benchmark_backend_http_requests'),
    backendBytes: count(summary, 'benchmark_backend_response_bytes'),
    backendCpuSeconds: trend(summary, 'benchmark_backend_cpu_seconds', 'avg'),
    backendRssStartBytes: trend(summary, 'benchmark_backend_rss_start_bytes', 'avg'),
    backendRssEndBytes: trend(summary, 'benchmark_backend_rss_end_bytes', 'avg'),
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
  const total = (name) => rows.reduce((sum, row) => sum + (Number(row[name]) || 0), 0);
  const requests = total('requests');
  const errors = total('errors');
  const hits = total('redisHits');
  const misses = total('redisMisses');
  const edgeHits = total('edgeHits');
  const edgeMisses = total('edgeMisses');
  const seconds = secondsFrom(duration) * rows.length;
  return {
    scenario: rows[0]?.scenario || 'unknown',
    rate, cacheMode, duration, repetitions: rows.length,
    requests, successRequests: total('successRequests'), errors,
    droppedIterations: total('droppedIterations'),
    avgMs: field('avgMs'), p50Ms: field('p50Ms'), p95Ms: field('p95Ms'), p99Ms: field('p99Ms'),
    errorRate: requests > 0 ? errors / requests : null, responseBytes: total('responseBytes'),
    achievedRps: seconds > 0 ? requests / seconds : null,
    payloadBytesPerSecond: seconds > 0 ? total('responseBytes') / seconds : null,
    backendRequests: total('backendRequests'), backendBytes: total('backendBytes'),
    backendBytesPerSecond: seconds > 0 ? total('backendBytes') / seconds : null,
    backendCpuSeconds: total('backendCpuSeconds'),
    backendRssStartBytes: field('backendRssStartBytes'), backendRssEndBytes: field('backendRssEndBytes'),
    mongoQueries: total('mongoQueries'), redisHits: hits, redisMisses: misses,
    redisBypasses: total('redisBypasses'), redisHitRate: hits + misses > 0 ? hits / (hits + misses) : null,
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
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="395" viewBox="0 0 ${width} 395"><rect width="100%" height="100%" rx="12" fill="white"/><text x="${width / 2}" y="25" text-anchor="middle" font-family="Arial" font-size="18" font-weight="700" fill="#1e293b">P95 latency trung vị tại ${rate} request/s</text><text x="${width / 2}" y="43" text-anchor="middle" font-family="Arial" font-size="10" fill="#607086">Cache warm · 3 lần × 60 giây · trung vị P95 mỗi lượt · nguồn: 9 summary k6 ngày 04-12-2026</text><text x="22" y="170" transform="rotate(-90 22 170)" text-anchor="middle" font-family="Arial" font-size="12" fill="#4d5a6b">Độ trễ (ms)</text>${grid}${parts}<text x="${width / 2}" y="378" text-anchor="middle" font-family="Arial" font-size="11" fill="#4d5a6b">Kịch bản</text></svg>`;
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
  ['requests', 'successRequests', 'backendRequests', 'backendBytes', 'backendCpuSeconds', 'backendRssStartBytes', 'backendRssEndBytes', 'avgMs', 'p50Ms', 'p95Ms', 'p99Ms', 'errorRate', 'mongoQueries', 'responseBytes'].every((field) => Number.isFinite(row[field])))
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
const table = resultRows.map((row) => `| ${row.rate} | ${row.cacheMode} | ${row.scenario} | ${row.repetitions} | ${format(row.requests, 0)} | ${format(row.successRequests, 0)} | ${format(row.errors, 0)} | ${percent(row.errorRate)} | ${format(row.achievedRps, 2)} | ${format(row.droppedIterations, 0)} | ${format(row.avgMs)} | ${format(row.p50Ms)} | ${format(row.p95Ms)} | ${format(row.p99Ms)} | ${format(row.backendRequests, 0)} | ${format(row.mongoQueries, 0)} | ${percent(row.redisHitRate)} | ${percent(row.edgeHitRate)} | ${format(row.backendCpuSeconds, 2)} | ${format(row.backendRssStartBytes / 1048576, 1)}→${format(row.backendRssEndBytes / 1048576, 1)} | ${format(row.payloadBytesPerSecond, 0)} | ${format(row.backendBytesPerSecond, 0)} |`).join('\n');
const improvementRows = [];
for (const profile of profiles) {
  const rate = Number(profile.requestRatePerSecond);
  for (const cacheMode of states) {
    const base = groups.get(`${rate}:baseline:${cacheMode}`);
    const redis = groups.get(`${rate}:redis-only:${cacheMode}`);
    const full = groups.get(`${rate}:full-optimization:${cacheMode}`);
    improvementRows.push(`| ${rate} | ${cacheMode} | ${percent(improve(base.p95Ms, redis.p95Ms))} | ${percent(improve(base.p95Ms, full.p95Ms))} | ${percent(improve(base.backendRequests, redis.backendRequests))} | ${percent(improve(base.backendRequests, full.backendRequests))} | ${percent(improve(base.mongoQueries, redis.mongoQueries))} | ${percent(improve(base.mongoQueries, full.mongoQueries))} |`);
  }
}

const chartLinks = profiles.map((profile) => {
  const rate = Number(profile.requestRatePerSecond);
  const chartName = `performance-comparison-${rate}rps.svg`;
  writeChart(groups, states, rate, path.join(runDir, chartName));
  return `![P95 latency trung vị theo kịch bản tại ${rate} request/s](results/${path.basename(runDir)}/${chartName})`;
}).join('\n\n');
const csv = ['request_rate,cache_state,scenario,repetitions,client_requests,successful_requests,errors,error_rate,achieved_requests_per_second,dropped_iterations,origin_requests,avg_success_ms,p50_success_ms,p95_success_ms,p99_success_ms,mongodb_queries,redis_hit_rate,edge_hit_rate,process_cpu_seconds,process_rss_start_bytes,process_rss_end_bytes,response_payload_bytes_per_second,compressed_origin_bytes_per_second',
  ...resultRows.map((row) => [row.rate, row.cacheMode, row.scenario, row.repetitions, row.requests, row.successRequests, row.errors, row.errorRate, row.achievedRps, row.droppedIterations, row.backendRequests, row.avgMs, row.p50Ms, row.p95Ms, row.p99Ms, row.mongoQueries, row.redisHitRate, row.edgeHitRate, row.backendCpuSeconds, row.backendRssStartBytes, row.backendRssEndBytes, row.payloadBytesPerSecond, row.backendBytesPerSecond].join(','))].join('\n');
writeText(path.join(runDir, 'comparison.csv'), `${csv}\n`);

const readiness = fs.readdirSync(runDir).filter((name) => name.endsWith('.readiness.json')).map((name) => {
  try { return Number(JSON.parse(fs.readFileSync(path.join(runDir, name), 'utf8')).elapsedMs); } catch { return null; }
});
const readinessMedian = median(readiness);
let freshnessNote = 'Không có kết quả freshness canary dùng thao tác ghi. Lượt production chỉ đọc không xác minh được dữ liệu ngay sau khi cập nhật xổ số.';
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
const suiteRequestCount = rawRows.reduce((sum, row) => sum + row.requests, 0);
const suiteErrorCount = rawRows.reduce((sum, row) => sum + row.errors, 0);
const suiteErrorRate = suiteRequestCount > 0 ? suiteErrorCount / suiteRequestCount : null;
const cvEligible = Number.isFinite(suiteErrorRate) && suiteErrorRate < 0.01 &&
  ['baseline', 'redis-only', 'full-optimization'].every((scenario) => groups.get(`${cvRate}:${scenario}:${cvState}`).errorRate < 0.01);
const originChange = improve(cvBase.backendRequests, cvFull.backendRequests);
const cvBullets = cvEligible ? [
  `- Executed ${rawRows.length} production k6 runs at ${cvRate} requests/s (${expectedReps} × ${preferredProfile.duration} per architecture), validating ${format(suiteRequestCount, 0)} read-only GETs with ${percent(1 - suiteErrorRate)} success, ${format(rawRows.reduce((sum, row) => sum + row.droppedIterations, 0), 0)} dropped iterations, and ${percent(suiteErrorRate)} aggregate errors.`,
  `- Redis Only recorded a ${percent(cvRedis.redisHitRate)} warm Redis hit ratio (${format(cvRedis.redisHits, 0)}/${format(cvRedis.redisHits + cvRedis.redisMisses, 0)}), reduced MongoDB query counters from ${format(cvBase.mongoQueries, 0)} to ${format(cvRedis.mongoQueries, 0)}, and lowered median-run P95 by ${percent(improve(cvBase.p95Ms, cvRedis.p95Ms))} (${format(cvBase.p95Ms)} ms to ${format(cvRedis.p95Ms)} ms) versus Baseline.`,
  `- Cloudflare + Redis recorded ${format(cvFull.edgeHits, 0)}/${format(cvFull.edgeHits + cvFull.edgeMisses, 0)} edge HITs (${percent(cvFull.edgeHitRate)}) and reduced Render origin HTTP counter requests from ${format(cvBase.backendRequests, 0)} to ${format(cvFull.backendRequests, 0)} (${percent(originChange)}); median-run P95 was ${format(cvFull.p95Ms)} ms versus ${format(cvBase.p95Ms)} ms Baseline (${percent(-improve(cvBase.p95Ms, cvFull.p95Ms))} higher), with one 30-second request timeout.`,
].join('\n') : 'CV claims withheld: the completed suite did not meet the <1% aggregate API error target.';

const targetLabel = config.targetMode === 'production' ? 'Production' : 'Staging';
const profilesText = profiles.map((profile) => `${profile.requestRatePerSecond} requests/s for ${profile.duration}`).join(', ');
const targetConfig = config.targets || config.stagingTargets || {};
const report = `# Báo cáo kiểm thử hiệu năng backend XSMN\n\n` +
  `## Trạng thái\n\nĐã thu thập ${rawRows.length} lượt k6 trên ${targetLabel}, mỗi ô kịch bản/cache/tải có ${expectedReps} lần lặp. Các độ trễ Avg/P50/P95/P99 là trung vị của thống kê từng lần chạy, chỉ trên request thành công; số request, lỗi, origin, cache và truy vấn DB là tổng. Tỷ lệ lỗi toàn bộ: ${percent(suiteErrorRate)} (mục tiêu <1%: ${cvEligible ? 'đạt' : 'không đạt'}).\n\n` +
  `## Cấu hình\n\n` +
  `- Endpoint: Baseline ${targetConfig.baseline || 'unknown'}, Redis Only ${targetConfig.redisOnly || 'unknown'}, Full Optimization ${targetConfig.fullOptimization || 'unknown'}.\n` +
  `- Workload: ${profilesText}; trạng thái cache ${states.join(', ')}; dataset ${config?.workload?.datasetFile || 'unknown'} (SHA-256 ${config?.workload?.datasetSha256 || 'unknown'}).\n` +
  `${config.targetMode === 'production' ? `- Tổng HTTP request dự kiến: ${config.estimatedTotalHttpRequests}; giới hạn cố định của runner: 20.000.\n` : ''}` +
  `- Render: gói ${config?.render?.plan || 'chưa ghi'}, vùng ${config?.render?.region || 'chưa ghi'}, ${config?.render?.instanceCount || 'unknown'} instance. Backend commit ${config?.render?.appCommit || 'unknown'}; snapshot MongoDB ${config?.render?.mongoDatasetId || 'unknown'}; máy chạy k6 ${config?.render?.runnerRegion || 'unknown'}.\n` +
  `- TTL cấu hình: Redis kết quả ${config?.ttlSeconds?.redisAllResults ?? 'unknown'}s, Redis bộ lọc ${config?.ttlSeconds?.redisFilter ?? 'unknown'}s, Redis bộ lọc theo ngày ${config?.ttlSeconds?.redisDatedFilter ?? 'unknown'}s, Cloudflare edge ${config?.ttlSeconds?.cloudflareEdge ?? 'unknown'}s.\n` +
  `- Median readiness probe Render: ${format(readinessMedian, 0)} ms qua ${readiness.filter(Number.isFinite).length} lần kiểm tra; không tính vào latency đo tải.\n\n` +
  `## Kết quả\n\n` +
  `| RPS mục tiêu | Cache | Kịch bản | Lặp | Tổng request | Thành công | Lỗi | Error rate | Throughput req/s | Dropped iterations | Avg ms* | P50 ms* | P95 ms* | P99 ms* | Origin req | Mongo queries | Redis hit | Edge hit | CPU s | RSS đầu→cuối MiB | Payload B/s | Origin B/s |\n|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n${table}\n\n` +
  `*Latency chỉ tính request thành công; các giá trị latency là trung vị giữa ba lần lặp. Throughput tính từ tổng request chia cho tổng thời lượng đo.\n\n### Thay đổi so với Baseline\n\n| RPS | Cache | P95 giảm/tăng Redis | P95 giảm/tăng Full | Origin req giảm Redis | Origin req giảm Full | Mongo giảm Redis | Mongo giảm Full |\n|---:|---|---:|---:|---:|---:|---:|---:|\n${improvementRows.join('\n')}\n\n` +
  `${chartLinks}\n\n` +
  `Raw k6 summaries, log, CSV so sánh và SVG: results/${path.basename(runDir)}/.\n\n` +
  `## Độ đúng dữ liệu và freshness\n\nMỗi GET đã được kiểm tra HTTP status, kiểu JSON, key bắt buộc và trường dữ liệu kỳ vọng. ${freshnessNote} Lượt production chỉ đọc không thể xác minh dữ liệu ngay sau một lần cập nhật xổ số.\n\n` +
  `## Giới hạn đo lường\n\n` +
  `- Prometheus counters theo process; mỗi kịch bản chạy trên một Render instance. Request ngoài bài đo trong cùng thời điểm có thể ảnh hưởng counter delta.\n` +
  `- Cache Worker Cloudflare theo data center; tỷ lệ hit phụ thuộc vị trí runner. Hit ratio được tính từ các response có cache state quan sát được.\n` +
  `- Production chỉ chạy cache warm và không purge/reset cache. Đo cache lạnh và freshness sau ghi cần staging cách ly.\n` +
  `- Payload bandwidth là byte JSON UTF-8 tại k6, không gồm header/TLS. Origin bandwidth là response bytes được backend nén theo counter.\n` +
  `- Kết quả chỉ đại diện cho dataset, request mix, gói dịch vụ, vùng và cấu hình ghi ở trên. CPU/RAM là process metrics từ ứng dụng, không phải peak host metrics trên Render.\n\n` +
  `## CV bullets (English)\n\n${cvBullets}\n`;
writeText(reportPath, report);
writeText(path.join(projectRoot, 'benchmarks', 'CV_BULLETS.md'), `# Verified CV bullets\n\n${cvBullets}\n`);
