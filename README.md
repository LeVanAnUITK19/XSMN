# XSMN · Southern Vietnam lottery results

A Flutter application for browsing and checking Southern Vietnam lottery results. Express serves paginated results from MongoDB with Redis caching. Crawler jobs collect and submit results for scheduled publication.

[Google Play](https://play.google.com/store/apps/details?id=com.myapp.kqxs.miennam) · [Vietnamese README](README.vi.md) · [Monitoring setup](observability/README.md) · [CI workflow](.github/workflows/ci.yml)

## Architecture and request flow

```mermaid
flowchart TD
    Mobile[Flutter app] --> API[Express results API]
    Job[Scheduled ingestion] --> API
    API --> Redis[Redis cache]
    API -->|Cache miss| DB[MongoDB]
    Prom[Prometheus] -->|Scrape metrics| API
    Grafana[Grafana] --> Prom
```

| Read endpoint | Query |
| --- | --- |
| `GET /api/results` | Paginated results by date, newest first |
| `GET /api/results/filter` | Results filtered by region |
| `GET /api/results/filter-province` | Results filtered by province |

The [result controller](backend/src/controllers/result_controller.js) looks up a request-specific cache key, queries MongoDB on a miss and stores the result in Redis with a TTL. The list response sends a five-minute HTTP cache policy and a stale-while-revalidate window. The k6 script references a Cloudflare Workers URL. Edge cache rules and hit rates require separate measurement of the deployed Worker.

![API request flow](docs/request_flow.png)

## Local development

Use Docker Compose and Flutter. Copy configuration from the project examples where available. Use local values for MongoDB and Redis. When starting write jobs, configure a matching scheduler token for the API and producer.

```sh
docker compose up --build mongodb redis backend
curl -fsS http://localhost:3000/api/results/health

cd frontend
flutter pub get
flutter run
```

The root Compose file also defines crawler services. Start them separately when testing ingestion. The API entry point is [backend/server.js](backend/server.js). For a backend unit check from the repository root, run `node --test backend/test/digit.test.js`. For scheduler tests, install locked dependencies in `scheduler/` and run `node --test tests/*.test.js`.

## CI, delivery and scheduled updates

[GitHub Actions CI](.github/workflows/ci.yml) runs backend checks, container scanning and SonarCloud analysis. Deploy steps are guarded by main-branch pushes and relevant file changes. The workflow references Render deploy hooks for the backend and monitoring services. The [scheduled POST](.github/workflows/cron_job_post.yml) and [PUT](.github/workflows/cron_job_put.yml) jobs run the respective crawlers. The separate [scheduler](scheduler/README.md) contains job orchestration, validation and retry logic.

The API exposes application metrics. [Prometheus configuration](observability/prometheus/) and the [Grafana dashboard](observability/grafana/dashboards/xsmn-system-dashboard.json) live in the monitoring stack. Configure metrics access before connecting a scraper to a deployed instance.

## Load testing and evidence

The checked-in [k6 script](test/test.js) defines normal, stress and spike workloads. Point it explicitly at a local instance with representative seed data.

```sh
k6 run -e BASE_URL=http://localhost:3000 -e MODE=normal test/test.js
```

Record the tested commit, dataset, request mix, cache state, scenario duration, error rate and latency percentiles for each run. The script's cache-hit estimate uses response time as a proxy. VU targets describe the workload. For a performance claim, use raw results and record where the traffic originated. The repository currently contains the workload definition and monitoring assets. The separate benchmark harness is outside this README update.
