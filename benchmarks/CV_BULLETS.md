# Verified CV bullets

- Executed 9 production k6 runs at 10 requests/s (3 × 60s per architecture), validating 5,405 read-only GETs with 99.98% success, 0 dropped iterations, and 0.02% aggregate errors.
- Redis Only recorded a 100.00% warm Redis hit ratio (1,801/1,801), reduced MongoDB query counters from 3,602 to 0, and lowered median-run P95 by 29.17% (170.9 ms to 121.1 ms) versus Baseline.
- Cloudflare + Redis recorded 1,634/1,802 edge HITs (90.68%) and reduced Render origin HTTP counter requests from 1,802 to 168 (90.68%); median-run P95 was 447.8 ms versus 170.9 ms Baseline (162.01% higher), with one 30-second request timeout.
