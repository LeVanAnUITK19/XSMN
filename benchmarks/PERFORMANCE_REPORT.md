# XSMN backend performance benchmark

## Status

No formal load benchmark has been run. The production service quotas/current usage are not visible from this workspace, so the authorized 1, 5, 10, and 20 requests/s rounds were not started. Required production Redis and MongoDB counters are also absent from the live `/metrics` endpoint, and the scoped Redis-bypass code in this checkout has not been deployed.

The read-only probes below are real observations, but they are diagnostic smoke checks only. They do not establish scenario performance or support quantified CV claims.

## Read-only production probes

Observed 2026-12-04 against `xsmn-5jbi.onrender.com` and the documented Cloudflare Worker:

- `GET /api/results?page=1&limit=5` against the Render host returned HTTP 200, 5 records from 246 total, in one client sample of 393.9 ms. The UTF-8 JSON body was 3,933 bytes.
- Two identical GETs through the Worker returned HTTP 200 with the same SHA-256 body as the origin: `BF384394C9FB3CF6AB8E04C22010C8A875CEF10C853F9ECC7BADFC4377CCF201`.
- Both Worker responses reported `CF-Cache-Status: DYNAMIC` and `X-Cache: MISS`. These checks did not observe an Edge Cache hit.
- Production `/metrics` returned HTTP 200 and exposed the HTTP request, duration, response-byte, and process-memory metric families. `redis_cache_requests_total` and `mongodb_queries_total` were absent.
- Render metadata reports a Free Singapore service with one active instance. In the queried 60-minute resource sample, peak CPU was `0.00504` against a `0.15` limit, peak memory was 88.5 MB against 512 MiB, and one bandwidth point reported 0.084 MB. Render HTTP request-count and latency metric series were empty.
- Read-only MongoDB Atlas inspection found the `xsmn` project's `Cluster1` is a Free cluster in `AP_EAST_1` running MongoDB 8.0.39. Its `lottery_app` database reported 1 collection, 246 documents, 304,308 data bytes, 221,184 storage bytes, and 6 indexes totaling 593,920 bytes. These are a dbStats snapshot, not current utilization. The connected tools did not expose current operations, network throughput, or rolling transfer usage. MongoDB documents a 0.5 GB Free-cluster storage cap and 10 GB in/10 GB out transfer limits per rolling seven-day period; the remaining quota was not observable. ([Free Cluster Limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/))
- Read-only filter checks returned one record for `mien-nam` on 2026-11-28, including `TP. HCM` and `Long An`, and one record for `Tiền Giang` on 2026-11-29. Those exact filters are in the production dataset fixture.

Raw evidence without response data or credentials: [production-readonly-probes-2026-12-04.json](results/production-readonly-probes-2026-12-04.json).

## Local harness smoke check

The updated k6 script ran against a local Node.js mock at 2 requests/s for 2 seconds: 5 measured API requests, 0 response/schema errors, and 0% error rate. This verifies the harness path and thresholds only; the mock is synthetic and these numbers are not XSMN service performance.

The backend Node test suite passed 5/5 tests. k6 inspect passed for the staging and allowlisted production configurations; a local negative check confirmed that 21 requests/s is rejected by the production cap. The production runner's missing-opt-in and host-not-allowlisted checks also exited before network activity.

## Benchmark configuration

The runner supports three comparable scenarios: Baseline (authorized per-request Redis bypass on the direct origin), Redis Only (same direct origin with regular cache-aside), and Full Optimization (Cloudflare Worker plus Redis). Request profiles are configurable with `LOAD_PROFILES=1:30s,5:60s,10:60s,20:60s`; every profile uses the same GET dataset and at least three repetitions. Production profiles are capped at 20 requests/s, 60 seconds, and 20,000 estimated total HTTP requests.

Staging supports both cold and warm cache runs, using a staging-only cache reset. Production mode is warm-only and does not purge/reset Redis or Cloudflare. Production baseline requires code deployment plus `ALLOW_PRODUCTION_BENCHMARK=true`, an exact host allowlist, and a temporary bearer token. It requires the backend metrics before k6 starts measured traffic. See [README.md](README.md).

## Results and charts

No load-test percentiles, error rates, throughput, scenario improvement percentages, or benchmark charts are available. The single 393.9 ms probe is not an average or percentile. The report generator will create CSV results, P95 charts, and quantified CV bullets only after all configured cells have at least three valid runs and required metrics.

## Limitations

- Render's current resource sample was available, but monthly quota/usage was not. Upstash and Cloudflare account usage were not connected. Atlas reported a Free cluster; its connected tools did not expose current operations/network use or remaining rolling transfer quota. No quota was inferred from low sampled traffic or stored-data size.
- Redis/Mongo query metrics and the authorized production bypass are local code changes; they are not active on the deployed production service until a deployment and explicit environment configuration.
- The live Worker probe reported `MISS` twice, so its production Edge Cache behavior needs investigation before a Full Optimization result can be claimed.
- A read-only probe cannot prove the lottery freshness behavior after an update. Production writes, cache purges, and TTL-expiry freshness tests were not performed.

## CV bullets

Not generated: there are no verified load benchmark results from which to quantify performance claims.
