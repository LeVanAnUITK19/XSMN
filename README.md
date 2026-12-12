# XSMN · Southern Vietnam lottery results

XSMN combines a Flutter results browser with a Node.js ingestion and query API. Results can be read as a paginated list or filtered by region or province.

## Request and update paths

```mermaid
flowchart TD
    Mobile[Flutter app] --> API[Express results API]
    API --> Cache[Redis]
    API -->|Cache miss| DB[MongoDB]
    Jobs[Scheduled result updates] --> API
```

The result controller looks up the cache key, queries MongoDB on a miss and writes the response back with a TTL. The list handler sets an HTTP cache policy for downstream clients. Production edge behavior in the benchmark below is based on observed response headers; the Worker source and deployment rules were not available for source-level review.

## Source map

| Component | Entry point |
|---|---|
| API and routing | `backend/server.js`, `backend/src/routes/result_route.js` |
| Result queries and caching | `backend/src/controllers/result_controller.js` |
| Ingestion | `crawl/`, `scheduler/src/jobs/updateDailyResults.js` |
| Mobile application | `frontend/` |
| Metrics and dashboards | `observability/` |
| CI and scheduled jobs | `.github/workflows/` |

## Local checks

From the repository root, run the backend unit test with `node --test backend/test/digit.test.js`. For the scheduler, run `npm ci --ignore-scripts` in `scheduler/`, then `node --test tests/*.test.js`. The tests use local fixtures and injected dependencies. Before starting the API, configure a local MongoDB connection, Redis URL and scheduler token. The root Compose file also defines crawler services. Select only the local services you intend to run.

## Production Performance Benchmark (10 RPS)

The verified comparison ran against the production XSMN API at **10 requests/s for 60 seconds**, with **three repetitions per architecture**. All requests were read-only GETs using historical lottery data and warm caches. The same k6 runner in Vietnam and the same Render origin were used for each scenario.

### Architectures

```mermaid
flowchart LR
  subgraph A["A — Baseline"]
    A1["k6"] --> A2["Render API<br/>request-scoped Redis bypass"] --> A3["MongoDB"]
  end
  subgraph B["B — Redis Only"]
    B1["k6"] --> B2["Render API"] --> B3["Redis"]
    B3 -->|cache miss| B4["MongoDB"]
  end
  subgraph C["C — Cloudflare + Redis"]
    C1["k6"] --> C2["Cloudflare Worker"] --> C3["Render API"] --> C4["Redis"]
    C4 -->|cache miss| C5["MongoDB"]
  end
```

On warm-cache hits, Redis serves the result without querying MongoDB. In Scenario C, Cloudflare serves edge hits without forwarding the request to Render.

### Results

| Scenario | Request path | API requests (successful) | Throughput | Avg latency | P50 | P95 | P99 | Error rate | Dropped iterations |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Baseline | k6 → Render → MongoDB | 1,801 (1,801) | 10.01 req/s | 132.6 ms | 126.3 ms | 170.9 ms | 252.0 ms | 0% | 0 |
| Redis Only | k6 → Render → Redis → MongoDB on miss | 1,801 (1,801) | 10.01 req/s | 94.4 ms | 90.7 ms | 121.1 ms | 190.0 ms | 0% | 0 |
| Cloudflare + Redis | k6 → Cloudflare → Render → Redis → MongoDB on miss | 1,803 (1,802) | 10.02 req/s | 157.6 ms | 88.0 ms | 447.8 ms | 1,139.6 ms | 0.06% | 0 |

Latency values are the median of each run's statistics across three repetitions and include successful requests only. Error rates use all API requests. Scenario C had one 30-second response timeout; it remains included in the error rate.

| Scenario | Measured Render origin requests | Observed MongoDB queries | Redis hit ratio | Cloudflare edge hits | Compressed origin payload rate |
|---|---:|---:|---:|---:|---:|
| Baseline | 1,802 | 3,602 | Bypassed | — | 8,255 B/s |
| Redis Only | 1,801 | 0 | 100% (1,801/1,801) | — | 8,259 B/s |
| Cloudflare + Redis | 168 | 0 | 100% (168/168) | 90.68% (1,634/1,802) | 769 B/s |

Across the three architectures, k6 processed **5,405 API requests**: 5,404 succeeded, for a **0.02% overall error rate**, with **zero dropped iterations**. Under these warm-cache workloads:

- Redis reduced P95 latency by **29.17%** versus Baseline (170.9 ms to 121.1 ms).
- Cloudflare + Redis reduced measured Render origin requests by **90.68%** (1,802 to 168) and compressed origin payload transfer by **90.68%** (8,255 to 769 B/s).
- Observed MongoDB query counters fell by **100%** in both warm-cache Redis scenarios (3,602 to 0).
- Cloudflare recorded a **90.68% edge cache hit ratio** (1,634/1,802).
- Cloudflare reduced origin work, but its P95 latency was **162.01% higher** than Baseline (447.8 ms vs. 170.9 ms). It should not be described as a latency improvement in this test.

![P95 latency comparison for the three production scenarios at 10 RPS](benchmarks/results/20261204T123842Z/performance-comparison-10rps.svg)

### Reproduction and evidence

- [Full Vietnamese performance report](benchmarks/PERFORMANCE_REPORT.md)
- [English CV bullets](benchmarks/CV_BULLETS.md)
- [Benchmark runner, dataset, safety guards and reproduction guide](benchmarks/README.md)
- [Raw k6 summaries, comparison CSV, configuration and chart](benchmarks/results/20261204T123842Z/)
- [Production read-only dataset](benchmarks/datasets/production-read-only.sample.json)

These results are specific to the recorded dataset, request mix, warm-cache state, service plans, regions and runner location. Production Prometheus counters are process-local; the comparison used one Render instance, and unrelated traffic can affect counter deltas. The backend deployment SHA could not be independently read from the public endpoint. The production Worker source was not available for source-level review. The measured edge TTL was 10 seconds at test time; a later 20 RPS post-TTL attempt was interrupted and is kept as partial evidence, not used for these claims. See the full report for failed runs, raw evidence and measurement limitations.

## Production follow-up benchmark (20 RPS)

On December 13, 2026 (Vietnam time), the same three architectures completed **nine 60-second runs at 20 requests/s**, using the existing historical dataset and warm caches. All **10,804 measured API requests succeeded**, with **zero errors and zero dropped iterations**. The observed Cloudflare response TTL was 300 seconds. The deployed backend commit was independently confirmed through Render as `1748a92bfea8c3cdd444ca175ca99e163bf33bf3`, on a single Free instance in Singapore.

| Scenario | Requests / successful | Avg | P50 | P95 | P99 | Passed every run's acceptance criteria |
|---|---:|---:|---:|---:|---:|---|
| Baseline | 3,601 / 3,601 | 174.75 ms | 131.39 ms | 426.38 ms | 994.64 ms | No |
| Redis Only | 3,602 / 3,602 | 103.05 ms | 93.00 ms | 129.29 ms | 256.35 ms | Yes |
| Cloudflare + Redis | 3,601 / 3,601 | 123.69 ms | 182.18 ms | 215.65 ms | 243.77 ms | No |

Each latency cell is the **median of three per-run statistics**, not a pooled percentile. Each completed run achieved 20.00–20.02 measured requests/s. Redis reduced median run P95 by **69.68%** versus Baseline in this comparison. Redis hit 3,602/3,602 lookups; Cloudflare hit 3,588/3,601 requests (**99.64%**). Observed origin HTTP counter deltas were 3,601 / 3,603 / 13, while MongoDB query deltas were 7,202 / 0 / 0. Counter deltas can include unrelated traffic.

The median values do not show every slow run: Baseline repetition 2 reached **508.81 ms P95**; Cloudflare repetition 2 reached **917.41 ms P95 and 1,683.88 ms P99**. These exceeded the acceptance limits of P95 <500 ms and P99 <1,500 ms. **30 RPS was not run.** Redis passed every criterion in all three repetitions; this benchmark does not establish maximum sustainable capacity.

Cloudflare reduced origin work, but its latency varied even with a 99.42% hit ratio in the slow repetition. The 20 RPS median P95 was lower than Baseline and higher than Redis Only. No backend restart was observed; all 90 monitoring probes succeeded. Differences from the earlier 10 RPS run cannot be attributed to TTL alone because rate, date and runtime conditions also differed.

![Median run P95 latency for the three architectures at 20 RPS](benchmarks/results/20261212T174010Z/latency-20rps.svg)

- [20 RPS report and measurement limitations (Vietnamese)](benchmarks/results/20261212T174010Z/PERFORMANCE_REPORT_20RPS.md)
- [Per-run comparison CSV](benchmarks/results/20261212T174010Z/comparison.csv) · [English CV bullets](benchmarks/results/20261212T174010Z/CV_BULLETS_20RPS.md)
- [Raw k6 evidence, compressed JSONL and SHA-256 manifest](benchmarks/results/20261212T174010Z/)

An initial Baseline attempt was interrupted by an early request-count threshold check. Its raw evidence remains separate from the nine completed runs and is excluded from improvement claims. The local harness now evaluates the request-count threshold at the end of a run. Production rate limits and error, authentication and correctness guards remain in place.

[Original Vietnamese documentation](README.vi.md) · [Monitoring configuration](observability/README.md)
