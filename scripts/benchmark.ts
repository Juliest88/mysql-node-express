import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const DEFAULTS = Object.freeze({
  url: 'http://127.0.0.1:3331/health',
  method: 'GET',
  requests: 500,
  concurrency: 10,
  timeoutMs: 10_000,
});

const LIMITS = Object.freeze({
  requests: 100_000,
  concurrency: 100,
  timeoutMs: 60_000,
  warmup: 1_000,
});

type BenchmarkEnv = Readonly<Record<string, string | undefined>>;

interface BenchmarkConfig {
  readonly base: string;
  readonly count: number;
  readonly concurrency: number;
  readonly timeoutMs: number;
  readonly warmup: number;
  readonly method: string;
  readonly body: string | undefined;
  readonly headers: Readonly<Record<string, string>>;
}

interface RequestAttemptResult {
  ok: boolean;
  status?: number;
  latencyMs: number;
  error?: string;
}

interface MetricsCollector {
  samples: number[];
  statuses: Map<number, number>;
  errorReasons: Map<string, number>;
  successful: number;
  httpErrors: number;
  networkErrors: number;
}

interface LatencySummary {
  min: number | null;
  avg: number | null;
  p50: number | null;
  p90: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
  stdDev: number | null;
}

interface MeasurementResult {
  metrics: MetricsCollector;
  seconds: number;
  clientEventLoopP99Ms: number | null;
}

interface BenchmarkReport {
  target: string;
  count: number;
  concurrency: number;
  warmup: number;
  timeoutMs: number;
  seconds: number;
  requestsPerSecond: number;
  successfulPerSecond: number;
  successful: number;
  errors: number;
  successRate: number;
  errorRate: number;
  httpErrors: number;
  networkErrors: number;
  statuses: Record<string, number>;
  errorReasons: Record<string, number>;
  latencyMs: LatencySummary;
  clientEventLoopP99Ms: number | null;
}

interface RunBenchmarkOptions {
  fetchImpl?: typeof globalThis.fetch;
}

interface ErrorLike {
  code?: unknown;
  name?: unknown;
  cause?: {
    code?: unknown;
  };
}

function round(value: number, precision = 2): number {
  return Number(value.toFixed(precision));
}

function parseInteger(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  const result = Number(value ?? fallback);

  if (!Number.isInteger(result) || result < min || result > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }

  return result;
}

function parseTarget(value: string | undefined): URL {
  const url = new URL(value ?? DEFAULTS.url);

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new Error('Benchmark requires HTTP or HTTPS');
  }

  if (!ALLOWED_HOSTS.has(url.hostname)) {
    throw new Error('Benchmark is restricted to local development');
  }

  if (url.username || url.password) {
    throw new Error('URL credentials are not supported');
  }

  return url;
}

function parseMethod(env: BenchmarkEnv): string {
  const method = (env.BENCH_METHOD ?? DEFAULTS.method).trim().toUpperCase();

  if (SAFE_METHODS.has(method)) return method;

  if (!WRITE_METHODS.has(method)) {
    throw new Error(`Unsupported benchmark method: ${method}`);
  }

  if (env.BENCH_ALLOW_WRITES !== 'true') {
    throw new Error(`${method} requires BENCH_ALLOW_WRITES=true`);
  }

  return method;
}

function parseBody(value: string | undefined, method: string): string | undefined {
  if (value === undefined) return undefined;

  if (method === 'GET' || method === 'HEAD') {
    throw new Error(`${method} does not support a request body`);
  }

  try {
    JSON.parse(value);
    return value;
  } catch {
    throw new Error('BENCH_BODY must contain valid JSON');
  }
}

function createHeaders(
  token: string | undefined,
  body: string | undefined,
): Readonly<Record<string, string>> {
  return Object.freeze({
    accept: 'application/json',
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  });
}

/**
 * Parse and validate benchmark configuration.
 */
export function parseConfig(env: BenchmarkEnv = process.env): BenchmarkConfig {
  const count = parseInteger(
    env.BENCH_REQUESTS,
    DEFAULTS.requests,
    1,
    LIMITS.requests,
    'BENCH_REQUESTS',
  );

  const requestedConcurrency = parseInteger(
    env.BENCH_CONCURRENCY,
    DEFAULTS.concurrency,
    1,
    LIMITS.concurrency,
    'BENCH_CONCURRENCY',
  );

  const concurrency = Math.min(requestedConcurrency, count);

  const timeoutMs = parseInteger(
    env.BENCH_TIMEOUT_MS,
    DEFAULTS.timeoutMs,
    1,
    LIMITS.timeoutMs,
    'BENCH_TIMEOUT_MS',
  );

  const warmup = parseInteger(env.BENCH_WARMUP, concurrency, 0, LIMITS.warmup, 'BENCH_WARMUP');

  const method = parseMethod(env);
  const body = parseBody(env.BENCH_BODY, method);

  return Object.freeze({
    base: parseTarget(env.BENCH_URL).href,
    count,
    concurrency,
    timeoutMs,
    warmup,
    method,
    body,
    headers: createHeaders(env.BENCH_TOKEN, body),
  });
}

/**
 * Concurrent worker pool.
 *
 * Executes exactly count tasks with bounded concurrency.
 */
async function runWorkerPool(
  count: number,
  concurrency: number,
  task: (index: number) => Promise<void>,
): Promise<void> {
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < count) {
      const index = cursor++;
      await task(index);
    }
  }

  await Promise.all(Array.from({ length: Math.min(count, concurrency) }, () => worker()));
}

/**
 * Benchmark request adapter.
 */
function getErrorReason(error: unknown): string {
  const err = error as ErrorLike | null | undefined;
  const reason = err?.cause?.code ?? err?.code ?? err?.name;
  return typeof reason === 'string' && reason.length > 0 ? reason : 'UnknownError';
}

function createRequester(
  config: BenchmarkConfig,
  fetchImpl: typeof globalThis.fetch,
): () => Promise<RequestAttemptResult> {
  return async function request(): Promise<RequestAttemptResult> {
    const started = performance.now();

    try {
      const response = await fetchImpl(config.base, {
        method: config.method,
        headers: config.headers,
        body: config.body,
        signal: AbortSignal.timeout(config.timeoutMs),
        redirect: 'error',
      });

      // Consume the response without buffering the entire body.
      if (response.body) {
        for await (const chunk of response.body) {
          // Intentionally discard response data.
          void chunk;
        }
      }

      return {
        ok: response.ok,
        status: response.status,
        latencyMs: performance.now() - started,
        error: response.ok ? undefined : `HTTP_${response.status}`,
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: performance.now() - started,
        error: getErrorReason(error),
      };
    }
  };
}

/**
 * Metrics collector.
 */
function increment<K>(map: Map<K, number>, key: K): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function createMetrics(): MetricsCollector {
  return {
    samples: [],
    statuses: new Map<number, number>(),
    errorReasons: new Map<string, number>(),
    successful: 0,
    httpErrors: 0,
    networkErrors: 0,
  };
}

function recordResult(metrics: MetricsCollector, result: RequestAttemptResult): void {
  if (result.status !== undefined) {
    increment(metrics.statuses, result.status);
  }

  if (result.ok) {
    metrics.successful++;
    metrics.samples.push(result.latencyMs);
    return;
  }

  if (result.status === undefined) {
    metrics.networkErrors++;
  } else {
    metrics.httpErrors++;
  }

  increment(metrics.errorReasons, result.error ?? 'UnknownError');
}

function totalErrors(metrics: MetricsCollector): number {
  return metrics.httpErrors + metrics.networkErrors;
}

/**
 * Statistical analysis.
 */
function percentile(samples: readonly number[], fraction: number): number | null {
  const index = Math.ceil(samples.length * fraction) - 1;
  return roundSample(samples[Math.max(index, 0)]);
}

function roundSample(value: number | undefined): number | null {
  return value === undefined ? null : round(value);
}

export function summarizeLatency(samples: readonly number[]): LatencySummary {
  if (samples.length === 0) {
    return {
      min: null,
      avg: null,
      p50: null,
      p90: null,
      p95: null,
      p99: null,
      max: null,
      stdDev: null,
    };
  }

  const sorted = [...samples].sort((a, b) => a - b);

  const average = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;

  const variance = sorted.reduce((sum, value) => sum + (value - average) ** 2, 0) / sorted.length;

  return {
    min: roundSample(sorted[0]),
    avg: round(average),
    p50: percentile(sorted, 0.5),
    p90: percentile(sorted, 0.9),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    max: roundSample(sorted.at(-1)),
    stdDev: round(Math.sqrt(variance)),
  };
}

/**
 * Warmup phase.
 */
async function runWarmup(
  config: BenchmarkConfig,
  request: () => Promise<RequestAttemptResult>,
): Promise<number> {
  const metrics = createMetrics();

  await runWorkerPool(config.warmup, config.concurrency, async () => {
    recordResult(metrics, await request());
  });

  if (totalErrors(metrics) > 0) {
    throw new Error(`Warmup failed: ${JSON.stringify(Object.fromEntries(metrics.errorReasons))}`);
  }

  return metrics.successful;
}

/**
 * Measurement phase.
 */
async function measure(
  config: BenchmarkConfig,
  request: () => Promise<RequestAttemptResult>,
): Promise<MeasurementResult> {
  const metrics = createMetrics();
  const delay = monitorEventLoopDelay({ resolution: 10 });

  delay.enable();

  const started = performance.now();

  try {
    await runWorkerPool(config.count, config.concurrency, async () => {
      recordResult(metrics, await request());
    });
  } finally {
    delay.disable();
  }

  return {
    metrics,
    seconds: (performance.now() - started) / 1000,
    clientEventLoopP99Ms: delay.count > 0 ? round(delay.percentile(99) / 1e6) : null,
  };
}

/**
 * Report builder.
 */
function createReport(
  config: BenchmarkConfig,
  warmup: number,
  measurement: MeasurementResult,
): BenchmarkReport {
  const { metrics, seconds, clientEventLoopP99Ms } = measurement;
  const errors = totalErrors(metrics);

  const target = new URL(config.base);

  return {
    target: `${config.method} ${target.origin}${target.pathname}`,
    count: config.count,
    concurrency: config.concurrency,
    warmup,
    timeoutMs: config.timeoutMs,

    seconds: round(seconds, 3),

    requestsPerSecond: round(config.count / seconds),
    successfulPerSecond: round(metrics.successful / seconds),

    successful: metrics.successful,
    errors,

    successRate: round((metrics.successful / config.count) * 100),

    errorRate: round((errors / config.count) * 100),

    httpErrors: metrics.httpErrors,
    networkErrors: metrics.networkErrors,

    statuses: Object.fromEntries(metrics.statuses),
    errorReasons: Object.fromEntries(metrics.errorReasons),

    latencyMs: summarizeLatency(metrics.samples),
    clientEventLoopP99Ms,
  };
}

/**
 * Public benchmark orchestrator.
 */
export async function runBenchmark(
  env: BenchmarkEnv = process.env,
  { fetchImpl = globalThis.fetch }: RunBenchmarkOptions = {},
): Promise<BenchmarkReport> {
  const config = parseConfig(env);
  const request = createRequester(config, fetchImpl);

  const warmup = await runWarmup(config, request);
  const measurement = await measure(config, request);

  return createReport(config, warmup, measurement);
}

/**
 * CLI adapter.
 */
async function runCli(): Promise<void> {
  try {
    const report = await runBenchmark();

    console.log(JSON.stringify(report, null, 2));

    if (report.errors > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`Benchmark failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli();
}
