import { performance } from 'node:perf_hooks';

const url = process.argv[2];
const timeoutSeconds = Number(process.argv[3] || 180);
const maxProbes = process.argv[4] ? Number(process.argv[4]) : Number.POSITIVE_INFINITY;
if (!url) throw new Error('Usage: node benchmarks/readiness.mjs <health-url> [timeout-seconds]');

const started = performance.now();
const deadline = started + timeoutSeconds * 1000;
let probes = 0;
let lastStatus = null;
let lastError = null;

while (performance.now() < deadline && probes < maxProbes) {
  probes += 1;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    lastStatus = response.status;
    if (response.status === 200) {
      console.log(JSON.stringify({
        ready: true,
        elapsedMs: Math.round(performance.now() - started),
        probes,
      }));
      process.exit(0);
    }
  } catch (error) {
    lastError = error.name || 'fetch_error';
  }
  await new Promise((resolve) => setTimeout(resolve, 2000));
}

console.error(JSON.stringify({ ready: false, probes, lastStatus, lastError }));
process.exit(1);
