# Verified CV bullets

- Executed 9 production k6 runs at 10 requests/s (3 × 60s per architecture), validating 5,405 read-only GETs with 99.98% success, 0 dropped iterations, and 0.02% aggregate errors.
- Redis Only recorded a 100.00% warm Redis hit ratio (1,801/1,801), reduced MongoDB query counters from 3,602 to 0, and lowered median-run P95 by 29.17% (170.9 ms to 121.1 ms) versus Baseline.
- Cloudflare + Redis recorded 1,634/1,802 edge HITs (90.68%) and reduced Render origin HTTP counter requests from 1,802 to 168 (90.68%); median-run P95 was 447.8 ms versus 170.9 ms Baseline (162.01% higher), with one 30-second request timeout.

## Follow-up at 20 requests/s

- Benchmarked three production caching architectures with k6 across nine completed 60-second runs at 20 requests/s, recording 10,804 successful API requests, zero observed errors and zero dropped iterations.
- Measured a 69.68% reduction in median run P95 latency with Redis (426.38 ms to 129.29 ms) under warm-cache workloads; Redis met the stated acceptance criteria in all three repetitions.
- Observed a 99.64% Cloudflare edge-cache hit ratio (3,588/3,601) and zero MongoDB query counter increments during the Redis and edge-cache measurement windows.

Evidence: [20 RPS report](results/20261212T174010Z/PERFORMANCE_REPORT_20RPS.md) and [per-run CSV](results/20261212T174010Z/comparison.csv). Baseline and Cloudflare each had one repetition that exceeded latency limits; the comparison does not establish maximum sustainable capacity. No 30 RPS test was performed. Interrupted attempts are excluded from these bullets.
