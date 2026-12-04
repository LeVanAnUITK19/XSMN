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

The result controller looks up the cache key, queries MongoDB on a miss and writes the response back with a TTL. The list handler sets an HTTP cache policy for downstream clients. The k6 script references a Cloudflare Workers endpoint. Its configured URL alone cannot establish the deployed edge rules.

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

## Performance evidence

`test/test.js` defines normal, stress and spike workloads. The current stress stages target 500, 700, 1,000 and 1,500 VUs. A stage target is a workload setting. Publishing throughput or latency requires a run export with the tested commit, environment, duration, endpoint mix and cache state. The default target in the script is remote. For authorized local testing set BASE_URL explicitly to the local API. The cache-hit metric uses latency as a proxy.

[Original Vietnamese documentation](README.vi.md) · [Monitoring configuration](observability/README.md)
