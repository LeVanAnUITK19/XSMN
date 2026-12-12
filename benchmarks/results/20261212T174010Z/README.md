# Production benchmark evidence: 20 RPS

Recorded on December 13, 2026 in Vietnam (directory timestamps use UTC). This directory contains nine completed 60-second production trials at 20 requests/s and one interrupted Baseline attempt. No 30 RPS trial was run.

- [Performance report and limitations (Vietnamese)](PERFORMANCE_REPORT_20RPS.md)
- [Per-run CSV](comparison.csv) and [JSON](comparison.json)
- [Median run P95 chart](latency-20rps.svg)
- [English CV bullets](CV_BULLETS_20RPS.md)
- [Resource samples](resource-monitor.jsonl) and [resource summary](resource-summary.json)
- [Original pre-run configuration](run-config.json)
- [Evidence SHA-256 manifest](evidence-manifest.json)

All 10,804 measured requests in the nine completed runs succeeded, with zero dropped iterations. Redis met all acceptance criteria in every repetition. Baseline repetition 2 exceeded the P95 limit; Cloudflare repetition 2 exceeded P95 and P99 limits. Median values do not establish maximum sustainable capacity.

The interrupted `baseline-warm-r20-1.*` files are retained and excluded from the completed comparison. The replacement run is `baseline-warm-r20-1-rerun.*`. The original plan budget was 11,100 HTTP requests; the additional attempt increased the actual k6 HTTP count to **12,043**, including setup and teardown. Separate preflight, recovery and monitoring requests are outside that count. This remained below the runner's fixed 20,000-request production budget and the verified free-tier headroom.

Each summary has raw k6 points in `.raw.jsonl.gz`, an exit code and available console/readiness evidence. Gzip compression preserves the original JSONL bytes. The manifest records compressed and decompressed SHA-256 values and excludes itself. Account quota screenshots, token files and temporary progress/helper files are excluded from publication.

To decompress one raw file locally with Node.js, run from this directory:

```bash
node -e "const f=require('node:fs'),z=require('node:zlib'),p='baseline-warm-r20-1-rerun.raw.jsonl.gz';f.writeFileSync(p.slice(0,-3),z.gunzipSync(f.readFileSync(p)));"
```

For an actual future load run, follow the [benchmark reproduction guide](../../README.md), reconfirm provider quotas and use a fresh temporary token. The production cap remains 20 RPS. The actual published run order is documented in the report; the standard runner begins with Baseline.
