import { performance, monitorEventLoopDelay } from 'node:perf_hooks';

const base = new URL(process.env.BENCH_URL || 'http://127.0.0.1:3331/health');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) {
  throw new Error('Benchmark is restricted to local development');
}
const count = Number(process.env.BENCH_REQUESTS || 500);
const concurrency = Number(process.env.BENCH_CONCURRENCY || 10);
if (
  !Number.isInteger(count) ||
  count < 1 ||
  count > 100000 ||
  !Number.isInteger(concurrency) ||
  concurrency < 1 ||
  concurrency > 100
)
  throw new Error('Invalid benchmark limits');
const headers = process.env.BENCH_TOKEN
  ? { authorization: `Bearer ${process.env.BENCH_TOKEN}` }
  : {};
const samples = [];
const statuses = {};
let next = 0;
let errors = 0;
async function request() {
  const start = performance.now();
  try {
    const response = await fetch(base, {
      headers,
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    });
    await response.arrayBuffer();
    statuses[response.status] = (statuses[response.status] || 0) + 1;
    if (response.ok) samples.push(performance.now() - start);
    else errors++;
  } catch {
    errors++;
  }
}
for (let i = 0; i < 5; i++) await request();
samples.length = 0;
for (const key of Object.keys(statuses)) delete statuses[key];
errors = 0;
const delay = monitorEventLoopDelay({ resolution: 10 });
delay.enable();
const started = performance.now();
await Promise.all(
  Array.from({ length: Math.min(concurrency, count) }, async () => {
    while (next++ < count) await request();
  }),
);
const seconds = (performance.now() - started) / 1000;
delay.disable();
samples.sort((a, b) => a - b);
const percentile = (p) =>
  samples.length ? Number(samples[Math.ceil(samples.length * p) - 1].toFixed(2)) : null;
console.log(
  JSON.stringify(
    {
      count,
      concurrency,
      seconds,
      requestsPerSecond: count / seconds,
      successfulPerSecond: samples.length / seconds,
      errors,
      statuses,
      latencyMs: {
        p50: percentile(0.5),
        p95: percentile(0.95),
        p99: percentile(0.99),
        max: percentile(1),
      },
      clientEventLoopP99Ms: delay.percentile(99) / 1e6,
    },
    null,
    2,
  ),
);
if (errors) process.exitCode = 1;
