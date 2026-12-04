import dotenv from 'dotenv';
import { createProductionRedisBypassMiddleware } from './productionBenchmarkAuth.js';

dotenv.config();

// Staging cache controls remain isolated behind an explicit environment flag.
export const benchmarkStagingEnabled = process.env.BENCHMARK_ENV === 'staging';
export const redisCacheBypassEnabled =
  benchmarkStagingEnabled && process.env.BENCHMARK_BYPASS_REDIS === 'true';

const productionBenchmarkEnabled = process.env.ALLOW_PRODUCTION_BENCHMARK === 'true';
const productionHostAllowlist = new Set(
  (process.env.PRODUCTION_HOST_ALLOWLIST || '')
    .split(',')
    .map((host) => host.trim().toLowerCase().replace(/\.$/, ''))
    .filter(Boolean),
);

/** Production bypass applies only to an explicitly authorized request. */
export const productionRedisBypassMiddleware = createProductionRedisBypassMiddleware({
  enabled: productionBenchmarkEnabled,
  staging: benchmarkStagingEnabled,
  allowedHosts: productionHostAllowlist,
  token: process.env.BENCHMARK_PRODUCTION_TOKEN,
});
