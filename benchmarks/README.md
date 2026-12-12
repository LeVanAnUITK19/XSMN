# XSMN backend benchmarks

Latest evidence: [20 RPS production follow-up](results/20261212T174010Z/README.md) — nine completed trials, 10,804 successful measured requests, zero errors and zero dropped iterations. Baseline and Cloudflare each had a repetition exceeding latency acceptance, so 30 RPS was not run. The earlier [10 RPS comparison](results/20261204T123842Z/) remains a separate dataset. The published 20 RPS raw point files use lossless gzip with SHA-256 hashes; see the evidence README for decompression instructions.

This harness measures the Node.js API on Render with Redis cache-aside and a Cloudflare Worker edge cache. It never changes production Redis TTLs. Staging cache resets are isolated behind `BENCHMARK_ENV=staging`; production benchmarking is read-only and remains blocked unless explicitly enabled with `ALLOW_PRODUCTION_BENCHMARK=true`, an exact host allowlist, and a request-scoped token.

## Findings from the repository

- Public GET endpoints are `GET /api/results`, `/api/results/filter`, and `/api/results/filter-province`. `GET /api/results/health` returns `OK`. POST and PUT are scheduler protected and write lottery results.
- Redis keys start with `results:`. The all-results TTL is 1,800 seconds; filters without a date use 300 seconds; dated filters use 3,600 seconds. Writes invalidate matching Redis keys with `SCAN`.
- `/api/results` sets `Cache-Control: public, max-age=300, stale-while-revalidate=60` only on the MongoDB miss path. The other read paths do not set that header.
- Prometheus HTTP counters and duration histograms already existed. This change adds Redis hit/miss/bypass and MongoDB query counters, and counts compressed response body bytes.
- The repository documents a production Cloudflare Worker URL and historical load-test figures, but does not contain the Worker source/configuration or raw benchmark results. Those historical figures are not used in the generated report or CV bullets.

## Isolated staging topology

Use a staging-only MongoDB database containing one fixed dataset snapshot and a dedicated staging Upstash Redis database. Do not point any benchmark service at production data or production Redis. Create two Render backend services from the same commit, plan, region, instance count, build command, and runtime settings:

| Scenario | Target | Backend environment |
|---|---|---|
| Baseline | Direct Render staging origin | `BENCHMARK_ENV=staging`; `BENCHMARK_BYPASS_REDIS=true`; staging MongoDB; no Redis connection is opened |
| Redis Only | Direct Render staging origin | `BENCHMARK_ENV=staging`; `BENCHMARK_BYPASS_REDIS=false`; same staging MongoDB snapshot; dedicated staging Redis |
| Full Optimization | Staging Cloudflare Worker URL | Same Redis-enabled Render origin and staging Redis as Redis Only; staging Worker caches public GET responses for `EDGE_TTL_SECONDS` (default 300) |

The baseline and Redis Only services should have identical Render resources; only the cache setting and Redis connection differ. The Full Optimization Worker forwards to the Redis Only origin. Clone/reset the staging MongoDB dataset before a comparison and keep it unchanged for all 18 measured runs. Configure `BENCHMARK_CONTROL_TOKEN` on each staging backend with the same randomly generated secret. Set `METRICS_TOKEN` if `/metrics` is protected. Keep each Render service at one instance so process-local Prometheus counters are complete.

The staging Worker is in [cloudflare-worker.js](cloudflare-worker.js), with a sample deploy manifest in [wrangler.toml.example](wrangler.toml.example). Deploy it as a separate Worker bound to a staging-only custom domain, with:

- `BACKEND_ORIGIN`: the Redis-enabled staging Render origin, without a path.
- `BENCHMARK_MODE=true`: enables a per-run cache-key variant for reproducible cold edge-cache trials.
- `EDGE_TTL_SECONDS=300`: intended edge freshness window; valid range is 1–3,600 seconds.

The Worker caches only the three public results GET routes. It bypasses writes, health, metrics, authorization-bearing requests, and cookie-bearing requests. Keep the staging Worker isolated from the existing production Worker.

## Guarded production mode

Production is opt-in and supports **warm-cache GET tests only**. The runner caps each profile at 20 requests/s and 60 seconds, caps a run at 20,000 estimated HTTP requests, and makes at most four readiness probes per trial. It does not call the cache-reset endpoint, purge Cloudflare, issue lottery writes, or accept cold-cache trials. Do not start a load profile until current Render, Upstash, MongoDB, and Cloudflare quotas/usage have been checked in their provider dashboards. The runner cannot inspect account-level usage.

The current checkout includes a request-scoped baseline bypass. It takes effect only after this code is deployed and the backend is configured with:

```text
ALLOW_PRODUCTION_BENCHMARK=true
PRODUCTION_HOST_ALLOWLIST=xsmn-5jbi.onrender.com
BENCHMARK_PRODUCTION_TOKEN=<temporary-high-entropy-token>
```

Ordinary requests are unchanged. Only GETs to `/api/results`, `/api/results/filter`, and `/api/results/filter-province` with `X-Benchmark-Redis-Bypass: true`, a matching bearer token, and a Host in the allowlist skip Redis reads and writes. Those bypass responses are marked `private, no-store`. The token should be separate from scheduler, metrics, and staging control tokens, and removed after testing.

After deployment, configure the local runner without storing credentials in the repository:

```bash
export BENCHMARK_TARGET_MODE=production
export ALLOW_PRODUCTION_BENCHMARK=true
export PRODUCTION_HOST_ALLOWLIST=xsmn-5jbi.onrender.com,long-queen-5b3a.levanan1902006.workers.dev
export BENCHMARK_PRODUCTION_TOKEN=<same-temporary-token-configured-on-Render>
export BASELINE_URL=https://xsmn-5jbi.onrender.com
export REDIS_ONLY_URL=https://xsmn-5jbi.onrender.com
export FULL_OPTIMIZATION_URL=https://long-queen-5b3a.levanan1902006.workers.dev
export LOAD_PROFILES=1:30s,5:60s,10:60s,20:60s
export REPEATS=3
```

Also set the plan, region, instance count, deployed commit, dataset identity, and runner region variables shown in the staging instructions. Keep `BASELINE_URL` and `REDIS_ONLY_URL` on the same direct origin. Production mode refuses a missing explicit opt-in, a host absent from the allowlist, cold cache state, non-result dataset paths, or required backend metrics not deployed. Its default profile is only `1:30s`; set a higher profile list only after verifying provider quotas and current usage. Do not use `BENCHMARK_CONTROL_TOKEN` in production.

Initial production probes on 2026-12-04 returned `CF-Cache-Status: DYNAMIC` and `X-Cache: MISS`. After the user changed the edge TTL, three identical GET probes observed `Cache-Control: public, max-age=300`, `CF-Cache-Status: HIT`, and increasing `Age`; the later official 10 RPS comparison used the prior observed 10-second edge TTL and recorded a 90.68% hit ratio. A subsequent 20 RPS attempt after the TTL change was interrupted by client TCP errors and is retained only as partial evidence. These runtime headers demonstrate observed edge hits, but the production Worker source, cache key and invalidation logic were not available for source-level review. See `results/20261204T132442Z/`, `results/20261204T123842Z/` and `results/20261204T135925Z/`.

## Configure and run

Install k6, curl, Node.js, and Bash (WSL or Git Bash on Windows). Store secrets in environment variables or a local secret manager; do not add them to this repository. Staging requires an explicit acknowledgement and exact staging-host allowlist. Production hosts require the separate allowlist and opt-in above.

Set these environment variables in the shell that will run the benchmark:

```bash
export BENCHMARK_STAGE_ACK=staging-only
export STAGING_HOST_ALLOWLIST=<baseline-host>,<redis-host>,<worker-host>
export BASELINE_URL=https://<baseline-staging>.onrender.com
export REDIS_ONLY_URL=https://<redis-staging>.onrender.com
export FULL_OPTIMIZATION_URL=https://<staging-worker-domain>
export BENCHMARK_CONTROL_TOKEN=<staging-only-reset-token>
export METRICS_TOKEN=<optional-metrics-token>
export BENCHMARK_RENDER_PLAN=<shared-render-plan>
export BENCHMARK_RENDER_REGION=<shared-render-region>
export BENCHMARK_RUNNER_REGION=<fixed-k6-runner-region>
export BENCHMARK_APP_COMMIT=<deployed-commit>
export BENCHMARK_MONGO_DATASET_ID=<staging-snapshot-id>
export BENCHMARK_INSTANCE_COUNT=1
```

Then run the default staging workload (20 scheduled requests/s for 60 seconds; 3 repetitions per scenario/cache state):

```bash
bash benchmarks/run-benchmark.sh
```

The runner performs all 18 default staging cells: 3 scenarios × cold/warm cache × 3 repetitions. `STAGING_HOST_ALLOWLIST` must list every exact target hostname. A comma-separated `LOAD_PROFILES` list adds an identical 3-scenario comparison at each rate/duration. It records the dataset SHA-256, Render plan/region, deployed commit, MongoDB snapshot ID, load-generator region, resets only staging Redis keys, uses a distinct staging Worker cache key, and records readiness separately from API latency. Keep the app commit, Render resources, region, instance count, MongoDB snapshot, and runner region identical across scenarios. To try a Render sleep/wake sample, set `IDLE_BEFORE_COLD_START_SECONDS=900`; platform sleep policy can vary.

Workload settings can be changed without editing the script:

```bash
LOAD_PROFILES=1:30s,5:60s,10:60s,20:60s REPEATS=3 PREALLOCATED_VUS=20 MAX_VUS=100 \
DATASET=benchmarks/datasets/read-endpoints.sample.json \
bash benchmarks/run-benchmark.sh
```

`REPEATS` cannot be below 3. The k6 script uses a constant-arrival-rate executor and records client requests, average/P50/P95/P99 latency, errors, UTF-8 payload bytes, Redis outcomes, Mongo query count, and Cloudflare hit/miss headers. Backend Prometheus metrics record total HTTP requests and compressed origin response bytes. Do not upload the run to k6 Cloud.

## Datasets and correctness

The default [read-endpoints.sample.json](datasets/read-endpoints.sample.json) exercises all three public GET routes and validates status, JSON type, required keys, and pagination fields. A separate [production-read-only.sample.json](datasets/production-read-only.sample.json) was validated with historical dates and province names observed from the public service. Copy or extend datasets with stable values for the environment under test. The optional `expected` object is a recursive subset check; `minArrayLength` and `arrayPath` can require non-empty result arrays. Each measured response must pass these checks for the request to count as correct.

Cold-cache runs start with Redis keys cleared. Warm-cache runs prefill the exact dataset requests before the measurement window; the prefill is excluded from k6's custom workload counters and backend metric deltas. The baseline stays in bypass mode in both states, so cold and warm are identical there.

To verify freshness after an actual update, reserve a disposable canary date/region in the staging MongoDB dataset. Copy and edit [freshness-canary.sample.json](datasets/freshness-canary.sample.json), set `FRESHNESS_DATASET` to that file, and review its `writeBody` and expected before/after values. Then explicitly authorize a staging-only write and run:

```bash
export FRESHNESS_CANARY_ACK=reserved-staging-canary
export BENCHMARK_STAGE_ACK=staging-only
export STAGING_HOST_ALLOWLIST=<all-exact-staging-hostnames>
export MUTATION_ORIGIN_URL="$REDIS_ONLY_URL"
export SCHEDULER_API_TOKEN=<staging-only-scheduler-token>
export EDGE_TTL_SECONDS=300
export FRESHNESS_RESULT_PATH=benchmarks/results/<run-id>/freshness.json
node benchmarks/verify-freshness.mjs
```

This check warms Redis and the staging Worker, writes the configured canary through the staging origin, verifies Redis invalidation immediately, waits past the configured edge TTL, and then requires Baseline, Redis Only, and Full Optimization responses to show the configured new value. It does not run as part of the read-only load test. The write is persistent in the staging database; use a reserved disposable record and restore/reset that test dataset afterward.

## Outputs and metric definitions

Each run creates `benchmarks/results/<UTC-run-id>/` with k6 JSON summaries, workload/target metadata, Render readiness timings, a CSV comparison, and an SVG P95 chart. The runner updates [PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md) with medians, improvement percentages versus Baseline, verified CV bullets, test configuration, and limitations only after all required metrics and repetitions are present. It never fills missing values with estimates.

Prometheus metrics added for benchmark analysis:

- `redis_cache_requests_total{route,result}` where result is `hit`, `miss`, or `bypass`.
- `mongodb_queries_total{operation}` for find, count, create, and update operations.
- Existing `http_requests_total`, `http_request_duration_seconds`, and `http_response_bytes_total`; response bytes now count compressed body chunks.
- k6 reports percentiles because the Prometheus histogram uses buckets and does not produce exact P50/P95/P99 values by itself.

The process-local metric deltas assume one Render instance and no unrelated traffic during the run. The report labels client payload bandwidth separately from compressed origin response bytes. Cloudflare documents that Cache API entries are local to the data center that handled the request; run the load generator from a consistent location and treat the edge hit rate as location-specific ([Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)).

## Safety

- `https://xsmn-5jbi.onrender.com` is treated as production. Staging mode blocks documented production hosts and rejects any host absent from the exact staging allowlist.
- The runner does not deploy code or enable provider settings. Production requires the user-controlled `ALLOW_PRODUCTION_BENCHMARK=true` opt-in and explicit hostname allowlist.
- `BENCHMARK_ENV` must be exactly `staging` for Redis bypass and the token-protected cache-reset endpoint to be available. Defaults leave production caching behavior enabled.
- Production mode is GET-only, warm-cache-only, and makes no cache-reset or Cloudflare-purge request. Do not use production mutations, scheduler tokens, deploy hooks, or staging control tokens in benchmark configuration.
- Check all provider quotas/current usage before load runs. If usage is unavailable, restrict activity to low-volume read-only diagnostics.

## Reproduce the published 10 RPS production comparison

The published official comparison is in `results/20261204T123842Z/`. It used the current production API with warm caches, 10 requests/s for 60 seconds, three repetitions per architecture, 20 preallocated VUs and 50 maximum VUs. The dataset SHA-256 is `b6a1ce254f29c831d7908681f6245d9308bd0dd5d462c0ec20ae0cf99a9195f9`. Only read-only GET requests are issued. The recorded run estimated 5,508 total HTTP requests including warm-up, readiness and metric scrapes; the API workload itself contained 5,405 measured requests.

Before any repeat, verify current Render, Upstash, Atlas and Cloudflare quotas, confirm the exact deployed backend supports the benchmark metrics and request-scoped bypass, and obtain authorization for that bounded production run. Do not run against production if the service is unstable or quota cannot be verified. The following is documentation only; it does not grant production authorization.

Use Git Bash or WSL from the repository root, with `k6`, `curl` and Node.js installed. Configure a fresh, high-entropy benchmark token on the Render service only for the approved run. Changing Render environment variables can restart the service. Never save the token in this repository, a tracked `.env` file, terminal transcript or run artifacts.

```bash
export BENCHMARK_TARGET_MODE=production
export ALLOW_PRODUCTION_BENCHMARK=true
export PRODUCTION_HOST_ALLOWLIST=xsmn-5jbi.onrender.com,long-queen-5b3a.levanan1902006.workers.dev
export BASELINE_URL=https://xsmn-5jbi.onrender.com
export REDIS_ONLY_URL=https://xsmn-5jbi.onrender.com
export FULL_OPTIMIZATION_URL=https://long-queen-5b3a.levanan1902006.workers.dev
export LOAD_PROFILES=10:60s
export REPEATS=3
export PREALLOCATED_VUS=20
export MAX_VUS=50
export RECOVERY_SECONDS=30
export DATASET=benchmarks/datasets/production-read-only.sample.json
export BENCHMARK_RENDER_PLAN=Free
export BENCHMARK_RENDER_REGION=REPLACE_WITH_VERIFIED_RENDER_REGION
export BENCHMARK_RUNNER_REGION=local-machine-vietnam
export BENCHMARK_APP_COMMIT=REPLACE_WITH_VERIFIED_DEPLOYED_BACKEND_COMMIT
export BENCHMARK_MONGO_DATASET_ID=REPLACE_WITH_VERIFIED_DATASET_SNAPSHOT

read -rsp 'Temporary benchmark token: ' BENCHMARK_PRODUCTION_TOKEN
export BENCHMARK_PRODUCTION_TOKEN
printf '\n'
bash benchmarks/run-benchmark.sh
unset BENCHMARK_PRODUCTION_TOKEN ALLOW_PRODUCTION_BENCHMARK PRODUCTION_HOST_ALLOWLIST
```

Replace the `REPLACE_WITH_...` values with verified service metadata before running. The recorded DNS pointed to `gcp-us-west1-1`, but the Render service region was not independently confirmed; fill in the region from the service dashboard rather than treating the DNS name as proof. The runner fixes production to warm-cache GETs, requires explicit host allowlists, limits each production cell to 20 RPS and 60 seconds, caps estimated requests at 20,000, and records each k6 summary and failure. After an approved run, remove `ALLOW_PRODUCTION_BENCHMARK`, the production host allowlist and the temporary token from Render, then verify the backend configuration is disabled. A local `unset` only clears the current shell; it does not revoke a token or change variables configured remotely.
