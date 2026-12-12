# Verified benchmark observations (20 RPS)

- Benchmarked three production caching architectures with k6 at 20 requests/second across 9 completed 60-second runs, recording 10,804 successful API responses with zero observed errors and zero dropped iterations.
- Measured a 69.68% reduction in median run P95 latency using Redis under warm-cache workloads; Redis passed the stated latency thresholds in all three runs.
- Observed a 99.64% Cloudflare edge-cache hit ratio and zero MongoDB queries during the Redis and edge-cache measurement windows.

Limitations: Baseline and Cloudflare each had a run that failed latency acceptance. These results do not establish maximum sustainable capacity or performance at 30 RPS. The interrupted Baseline attempt is retained separately and excluded from these claims.
