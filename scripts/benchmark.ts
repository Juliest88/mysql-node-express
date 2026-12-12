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

function round(value, precision = 2) {
  return Number(value.toFixed(precision));
}

function parseInteger(value, fallback, min, max, name) {
  const result = Number(value ?? fallback);

  if (!Number.isInteger(result) || result < min || result > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }

  return result;
}

function parseTarget(value) {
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

function parseMethod(env) {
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

function parseBody(value, method) {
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

function createHeaders(token, body) {
  return Object.freeze({
    accept: 'application/json',
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  });
}

/**
 * Parse and validate benchmark configuration.
 */
export function parseConfig(env = process.env) {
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
async function runWorkerPool(count, concurrency, task) {
  let cursor = 0;

  async function worker() {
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

function getErrorReason(error) {
  return error?.cause?.code ?? error?.code ?? error?.name ?? 'UnknownError';
}

function createRequester(config, fetchImpl) {
  return async function request() {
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

function increment(map, key) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function createMetrics() {
  return {
    samples: [],
    statuses: new Map(),
    errorReasons: new Map(),
    successful: 0,
    httpErrors: 0,
    networkErrors: 0,
  };
}

function recordResult(metrics, result) {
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

  increment(metrics.errorReasons, result.error);
}

function totalErrors(metrics) {
  return metrics.httpErrors + metrics.networkErrors;
}

/**
 * Statistical analysis.
 */

function percentile(samples, fraction) {
  if (samples.length === 0) return null;

  const index = Math.ceil(samples.length * fraction) - 1;

  return round(samples[Math.max(index, 0)]);
}

export function summarizeLatency(samples) {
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
    min: round(sorted[0]),
    avg: round(average),
    p50: percentile(sorted, 0.5),
    p90: percentile(sorted, 0.9),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    max: round(sorted.at(-1)),
    stdDev: round(Math.sqrt(variance)),
  };
}

/**
 * Warmup phase.
 */

async function runWarmup(config, request) {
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

async function measure(config, request) {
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

function createReport(config, warmup, measurement) {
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

export async function runBenchmark(env = process.env, { fetchImpl = globalThis.fetch } = {}) {
  const config = parseConfig(env);
  const request = createRequester(config, fetchImpl);

  const warmup = await runWarmup(config, request);
  const measurement = await measure(config, request);

  return createReport(config, warmup, measurement);
}

/**
 * CLI adapter.
 */

async function runCli() {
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
