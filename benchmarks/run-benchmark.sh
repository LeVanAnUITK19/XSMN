#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

# The local shell currently advertises an unusable proxy at 127.0.0.1:9.
# Use the direct route already checked by the read-only Node network probes.
unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy
export NO_PROXY='*' no_proxy='*'
# Git Bash rewrites slash-prefixed environment values (for example /metrics)
# when it launches native Windows executables such as k6.
export MSYS_NO_PATHCONV=1

TARGET_MODE="${BENCHMARK_TARGET_MODE:-staging}"
if [[ "$TARGET_MODE" == "staging" ]]; then
  [[ "${BENCHMARK_STAGE_ACK:-}" == "staging-only" ]] || {
    echo "Set BENCHMARK_STAGE_ACK=staging-only after verifying every target is isolated staging." >&2
    exit 2
  }
  : "${STAGING_HOST_ALLOWLIST:?Set a comma-separated exact STAGING_HOST_ALLOWLIST}"
elif [[ "$TARGET_MODE" == "production" ]]; then
  [[ "${ALLOW_PRODUCTION_BENCHMARK:-}" == "true" ]] || {
    echo "Production is blocked unless ALLOW_PRODUCTION_BENCHMARK=true." >&2
    exit 2
  }
  : "${PRODUCTION_HOST_ALLOWLIST:?Set a comma-separated explicit host allowlist}"
  : "${BENCHMARK_PRODUCTION_TOKEN:?Set the temporary request-scoped Redis-bypass token}"
else
  echo "BENCHMARK_TARGET_MODE must be staging or production." >&2
  exit 2
fi

: "${BASELINE_URL:?Set BASELINE_URL to the target origin}"
: "${REDIS_ONLY_URL:?Set REDIS_ONLY_URL to the Redis-enabled target origin}"
: "${FULL_OPTIMIZATION_URL:?Set FULL_OPTIMIZATION_URL to the Cloudflare Worker target}"
if [[ "$TARGET_MODE" == "staging" ]]; then
  : "${BENCHMARK_CONTROL_TOKEN:?Set the staging-only cache reset token}"
fi
: "${BENCHMARK_RENDER_PLAN:?Record the shared Render plan}"
: "${BENCHMARK_RENDER_REGION:?Record the shared Render region}"
: "${BENCHMARK_RUNNER_REGION:?Record the fixed k6 runner region}"
: "${BENCHMARK_APP_COMMIT:?Set the deployed backend commit}"
: "${BENCHMARK_MONGO_DATASET_ID:?Set the MongoDB dataset snapshot ID}"

REPEATS="${REPEATS:-3}"
if [[ -n "${LOAD_PROFILES:-}" ]]; then
  :
elif [[ "$TARGET_MODE" == "production" ]]; then
  LOAD_PROFILES="${RPS:-1}:${DURATION:-30s}"
else
  LOAD_PROFILES="${RPS:-20}:${DURATION:-60s}"
fi
PREALLOCATED_VUS="${PREALLOCATED_VUS:-20}"
MAX_VUS="${MAX_VUS:-100}"
DATASET="${DATASET:-benchmarks/datasets/read-endpoints.sample.json}"
HEALTH_TIMEOUT_SECONDS="${HEALTH_TIMEOUT_SECONDS:-240}"
RECOVERY_SECONDS="${RECOVERY_SECONDS:-30}"
IDLE_BEFORE_COLD_START_SECONDS="${IDLE_BEFORE_COLD_START_SECONDS:-0}"
CACHE_STATES="cold,warm"
if [[ "$TARGET_MODE" == "production" ]]; then CACHE_STATES="warm"; fi

if ! [[ "$RECOVERY_SECONDS" =~ ^[0-9]+$ ]] || (( RECOVERY_SECONDS > 300 )); then
  echo "RECOVERY_SECONDS must be an integer from 0 to 300." >&2
  exit 2
fi

if (( REPEATS < 3 )); then
  echo "REPEATS must be at least 3." >&2
  exit 2
fi
if [[ "${BENCHMARK_INSTANCE_COUNT:-1}" != "1" ]]; then
  echo "BENCHMARK_INSTANCE_COUNT must be 1 because backend Prometheus counters are process-local." >&2
  exit 2
fi
if ! command -v k6 >/dev/null || ! command -v curl >/dev/null || ! command -v node >/dev/null; then
  echo "This runner requires k6, curl, and Node.js on PATH." >&2
  exit 2
fi
if [[ ! -f "$DATASET" ]]; then
  echo "Dataset file not found: $DATASET" >&2
  exit 2
fi
DATASET="$(node -e 'process.stdout.write(require("node:path").resolve(process.argv[1]))' "$DATASET")"
DATASET_LABEL="$(node -e 'process.stdout.write(require("node:path").basename(process.argv[1]))' "$DATASET")"

IFS=',' read -r -a PROFILE_LIST <<< "$LOAD_PROFILES"
if ((${#PROFILE_LIST[@]} == 0)); then
  echo "LOAD_PROFILES must contain entries like 1:30s,5:60s." >&2
  exit 2
fi
for profile in "${PROFILE_LIST[@]}"; do
  if [[ ! "$profile" =~ ^([1-9][0-9]*):([0-9]+(ms|s|m|h))$ ]]; then
    echo "Invalid LOAD_PROFILES entry '$profile'; expected rate:duration such as 1:30s,5:60s." >&2
    exit 2
  fi
  if [[ "$TARGET_MODE" == "production" ]]; then
    if [[ ! "$profile" =~ ^([1-9][0-9]*):([1-9]|[1-5][0-9]|60)s$ ]] || (( BASH_REMATCH[1] > 20 )); then
      echo "Production profiles are capped at 1–20 requests/s and 1–60 seconds, for example 1:30s,5:60s." >&2
      exit 2
    fi
  fi
done
PROFILE_COUNT="${#PROFILE_LIST[@]}"
DATASET_REQUEST_COUNT="$(node -e 'const d=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(String((d.requests||[]).length))' "$DATASET")"
if (( DATASET_REQUEST_COUNT < 1 )); then
  echo "Dataset must contain at least one request." >&2
  exit 2
fi
ESTIMATED_TOTAL_REQUESTS=0
if [[ "$TARGET_MODE" == "production" ]]; then
  for profile in "${PROFILE_LIST[@]}"; do
    rate="${profile%%:*}"
    seconds="${profile#*:}"
    seconds="${seconds%s}"
    ESTIMATED_TOTAL_REQUESTS=$((ESTIMATED_TOTAL_REQUESTS + rate * seconds * REPEATS * 3))
  done
  trial_count=$((REPEATS * PROFILE_COUNT * 3))
  ESTIMATED_TOTAL_REQUESTS=$((ESTIMATED_TOTAL_REQUESTS + trial_count * DATASET_REQUEST_COUNT + trial_count * 8))
  if (( ESTIMATED_TOTAL_REQUESTS > 20000 )); then
    echo "Estimated production HTTP requests ($ESTIMATED_TOTAL_REQUESTS) exceed the fixed 20,000-request run budget." >&2
    exit 2
  fi
fi

check_url() {
  local label="$1"
  local url="$2"
  local host
  host="$(node -e 'try { const u=new URL(process.argv[1]); if(u.protocol!=="https:" && !["localhost","127.0.0.1"].includes(u.hostname)) process.exit(3); if(u.username||u.password||u.search||u.hash||!["","/"].includes(u.pathname)) process.exit(4); process.stdout.write(u.hostname.toLowerCase()); } catch { process.exit(2); }' "$url")" || {
    echo "$label must be an origin-only HTTPS URL (or local HTTP URL)." >&2
    exit 2
  }
  if [[ "$TARGET_MODE" == "staging" ]]; then
    case "$host" in
      xsmn-1.onrender.com|xsmn-5jbi.onrender.com|long-queen-5b3a.levanan1902006.workers.dev)
        echo "$label is a known production XSMN host and is blocked in staging mode." >&2
        exit 2
        ;;
    esac
    local staging_allowlist
    staging_allowlist=",$(printf '%s' "$STAGING_HOST_ALLOWLIST" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]'),"
    if [[ "$staging_allowlist" != *",$host,"* ]]; then
      echo "$label host '$host' is not in STAGING_HOST_ALLOWLIST." >&2
      exit 2
    fi
  else
    local allowlist
    allowlist=",$(printf '%s' "$PRODUCTION_HOST_ALLOWLIST" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]'),"
    if [[ "$allowlist" != *",$host,"* ]]; then
      echo "$label host '$host' is not in PRODUCTION_HOST_ALLOWLIST." >&2
      exit 2
    fi
  fi
}

check_url "BASELINE_URL" "$BASELINE_URL"
check_url "REDIS_ONLY_URL" "$REDIS_ONLY_URL"
check_url "FULL_OPTIMIZATION_URL" "$FULL_OPTIMIZATION_URL"

if [[ "$TARGET_MODE" == "production" ]]; then
  baseline_host="$(node -e 'process.stdout.write(new URL(process.argv[1]).host.toLowerCase())' "$BASELINE_URL")"
  redis_host="$(node -e 'process.stdout.write(new URL(process.argv[1]).host.toLowerCase())' "$REDIS_ONLY_URL")"
  [[ "$baseline_host" == "$redis_host" ]] || {
    echo "Production Baseline and Redis Only must use the same direct origin host." >&2
    exit 2
  }
  [[ "$CACHE_STATES" == "warm" ]] || {
    echo "Production cache resets/cold-cache trials are not supported." >&2
    exit 2
  }
  node -e 'const d=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); for(const r of d.requests||[]) { if(typeof r.path!=="string"||r.path.startsWith("//")) throw new Error("production datasets must use relative result paths"); const u=new URL(r.path,"https://dataset.invalid"); if(u.origin!=="https://dataset.invalid"||!["/api/results","/api/results/","/api/results/filter","/api/results/filter-province"].includes(u.pathname)) throw new Error(`production allows only result GET paths; rejected ${r.path}`); }' "$DATASET"
fi

RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)"
RUN_DIR="benchmarks/results/$RUN_ID"
mkdir -p "$RUN_DIR"

RUN_DIR="$RUN_DIR" \
TARGET_MODE="$TARGET_MODE" \
ESTIMATED_TOTAL_REQUESTS="$ESTIMATED_TOTAL_REQUESTS" \
LOAD_PROFILES="$LOAD_PROFILES" \
CACHE_STATES="$CACHE_STATES" \
REPEATS="$REPEATS" \
PREALLOCATED_VUS="$PREALLOCATED_VUS" \
MAX_VUS="$MAX_VUS" \
RECOVERY_SECONDS="$RECOVERY_SECONDS" \
DATASET="$DATASET" \
DATASET_LABEL="$DATASET_LABEL" \
BASELINE_URL="$BASELINE_URL" \
REDIS_ONLY_URL="$REDIS_ONLY_URL" \
FULL_OPTIMIZATION_URL="$FULL_OPTIMIZATION_URL" \
BENCHMARK_RENDER_PLAN="$BENCHMARK_RENDER_PLAN" \
BENCHMARK_RENDER_REGION="$BENCHMARK_RENDER_REGION" \
BENCHMARK_RUNNER_REGION="$BENCHMARK_RUNNER_REGION" \
BENCHMARK_APP_COMMIT="$BENCHMARK_APP_COMMIT" \
BENCHMARK_MONGO_DATASET_ID="$BENCHMARK_MONGO_DATASET_ID" \
BENCHMARK_INSTANCE_COUNT="${BENCHMARK_INSTANCE_COUNT:-1}" \
EDGE_TTL_SECONDS="${EDGE_TTL_SECONDS:-300}" \
node --input-type=module <<'NODE'
import fs from 'node:fs';
import { createHash } from 'node:crypto';
const host = (value) => new URL(value).host;
const config = {
  runId: process.env.RUN_DIR.split('/').at(-1),
  createdAt: new Date().toISOString(),
  targetMode: process.env.TARGET_MODE,
  estimatedTotalHttpRequests: Number(process.env.ESTIMATED_TOTAL_REQUESTS),
  workload: {
    loadProfiles: process.env.LOAD_PROFILES.split(',').map((profile) => {
      const [, rate, duration] = profile.match(/^(\d+):([\d.]+(?:ms|s|m|h))$/);
      return { requestRatePerSecond: Number(rate), duration };
    }),
    cacheStates: process.env.CACHE_STATES.split(','),
    repetitionsPerCell: Number(process.env.REPEATS),
    preAllocatedVUs: Number(process.env.PREALLOCATED_VUS),
    maxVUs: Number(process.env.MAX_VUS),
    recoverySeconds: Number(process.env.RECOVERY_SECONDS),
    datasetFile: process.env.DATASET_LABEL,
    datasetSha256: createHash('sha256').update(fs.readFileSync(process.env.DATASET)).digest('hex'),
  },
  targets: {
    baseline: host(process.env.BASELINE_URL),
    redisOnly: host(process.env.REDIS_ONLY_URL),
    fullOptimization: host(process.env.FULL_OPTIMIZATION_URL),
  },
  render: {
    plan: process.env.BENCHMARK_RENDER_PLAN,
    region: process.env.BENCHMARK_RENDER_REGION,
    instanceCount: Number(process.env.BENCHMARK_INSTANCE_COUNT),
    appCommit: process.env.BENCHMARK_APP_COMMIT,
    mongoDatasetId: process.env.BENCHMARK_MONGO_DATASET_ID,
    runnerRegion: process.env.BENCHMARK_RUNNER_REGION,
  },
  ttlSeconds: { redisAllResults: 1800, redisFilter: 300, redisDatedFilter: 3600, cloudflareEdge: Number(process.env.EDGE_TTL_SECONDS) },
};
fs.writeFileSync(`${process.env.RUN_DIR}/config.json`, JSON.stringify(config, null, 2));
NODE

if [[ "$TARGET_MODE" == "staging" ]]; then
  AUTH_CONFIG="$(mktemp)"
  trap 'rm -f "$AUTH_CONFIG"' EXIT
  chmod 600 "$AUTH_CONFIG"
  printf 'header = "Authorization: Bearer %s"\n' "$BENCHMARK_CONTROL_TOKEN" > "$AUTH_CONFIG"
fi

reset_staging_cache() {
  local target_url="$1"
  curl --silent --show-error --fail --max-time 20 --config "$AUTH_CONFIG" \
    --request POST --output /dev/null "${target_url%/}/api/benchmark/cache/reset"
}

run_trial() {
  local scenario="$1" url="$2" cache_mode="$3" rate="$4" duration="$5" repetition="$6"
  local file_base="$RUN_DIR/$scenario-$cache_mode-r$rate-$repetition"
  local variant="$RUN_ID-$scenario-$cache_mode-r$rate-$repetition"
  local metrics_url="$url"
  if [[ "$scenario" == "full-optimization" ]]; then metrics_url="$REDIS_ONLY_URL"; fi

  if [[ "$TARGET_MODE" == "staging" ]]; then reset_staging_cache "$url"; fi
  if [[ "$TARGET_MODE" == "staging" && "$cache_mode" == "cold" && "$IDLE_BEFORE_COLD_START_SECONDS" -gt 0 ]]; then
    echo "Waiting $IDLE_BEFORE_COLD_START_SECONDS seconds before the cold-cache readiness probe."
    sleep "$IDLE_BEFORE_COLD_START_SECONDS"
  fi
  if [[ "$TARGET_MODE" == "production" ]]; then
    node benchmarks/readiness.mjs "${url%/}/api/results/health" "$HEALTH_TIMEOUT_SECONDS" 4 > "$file_base.readiness.json"
  else
    node benchmarks/readiness.mjs "${url%/}/api/results/health" "$HEALTH_TIMEOUT_SECONDS" > "$file_base.readiness.json"
  fi

  echo "Running $scenario / $cache_mode / $rate requests/s for $duration / repetition $repetition of $REPEATS ($TARGET_MODE)."
  local k6_status=0
  if BASE_URL="$url" \
  METRICS_BASE_URL="$metrics_url" \
  METRICS_ENDPOINT="/metrics" \
  BENCHMARK_TARGET_MODE="$TARGET_MODE" \
  BENCHMARK_STAGE_ACK="${BENCHMARK_STAGE_ACK:-}" \
  STAGING_HOST_ALLOWLIST="${STAGING_HOST_ALLOWLIST:-}" \
  ALLOW_PRODUCTION_BENCHMARK="${ALLOW_PRODUCTION_BENCHMARK:-}" \
  PRODUCTION_HOST_ALLOWLIST="${PRODUCTION_HOST_ALLOWLIST:-}" \
  BENCHMARK_PRODUCTION_TOKEN="${BENCHMARK_PRODUCTION_TOKEN:-}" \
  BENCHMARK_SCENARIO="$scenario" \
  METRICS_TOKEN="${METRICS_TOKEN:-}" \
  METRICS_PATH="${METRICS_PATH:-/metrics}" \
  CACHE_MODE="$cache_mode" \
  CACHE_VARIANT="$variant" \
  DATASET="$DATASET" \
  RPS="$rate" \
  DURATION="$duration" \
  PREALLOCATED_VUS="$PREALLOCATED_VUS" \
  MAX_VUS="$MAX_VUS" \
  SUMMARY_PATH="$file_base.json" \
  k6 run --include-system-env-vars --quiet --console-output "$file_base.log" benchmarks/benchmark.js; then
    :
  else
    k6_status=$?
  fi
  printf '%s\n' "$k6_status" > "$file_base.exit-code.txt"
  if (( RECOVERY_SECONDS > 0 )); then
    echo "Recovery period: ${RECOVERY_SECONDS}s."
    sleep "$RECOVERY_SECONDS"
  fi
  node benchmarks/readiness.mjs "${url%/}/api/results/health" 8 1 > "$file_base.recovery-readiness.json"
  return "$k6_status"
}

for repetition in $(seq 1 "$REPEATS"); do
  for profile in "${PROFILE_LIST[@]}"; do
    rate="${profile%%:*}"
    duration="${profile#*:}"
    for cache_mode in $(echo "$CACHE_STATES" | tr ',' ' '); do
      run_trial baseline "$BASELINE_URL" "$cache_mode" "$rate" "$duration" "$repetition"
      run_trial redis-only "$REDIS_ONLY_URL" "$cache_mode" "$rate" "$duration" "$repetition"
      run_trial full-optimization "$FULL_OPTIMIZATION_URL" "$cache_mode" "$rate" "$duration" "$repetition"
    done
  done
done

node benchmarks/generate-report.mjs "$RUN_DIR"
echo "Benchmark report updated: benchmarks/PERFORMANCE_REPORT.md"
echo "Raw k6 summaries: $RUN_DIR"
