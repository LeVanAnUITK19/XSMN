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

[Original Vietnamese documentation](README.vi.md) · [Monitoring configuration](observability/README.md)
