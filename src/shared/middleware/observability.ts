import { randomUUID } from 'node:crypto';
import { METHODS } from 'node:http';
import { performance } from 'node:perf_hooks';

import type {
  AuthEvents,
  AuthMetrics,
  Observability,
  ObservabilityMiddleware,
  ObservableRequest,
} from './observability.types.ts';

interface Logger {
  info?: (message: string, meta?: Record<string, unknown>) => void;
}

interface HistogramEntry {
  count: number;
  sum: number;
  buckets: Array<{ limit: number; count: number }>;
}

interface RequestMetrics {
  record: (labels: string, duration: number) => void;
  entries: () => IterableIterator<[string, HistogramEntry]>;
}

const BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1000, 5000] as const;
const HISTOGRAM_METRIC = 'http_request_duration_seconds';
const HTTP_METHODS: ReadonlySet<string> = new Set(METHODS);
const routerMounts = new WeakMap<ObservableRequest, string>();

/** Record the registered router prefix, not Express's request-derived baseUrl. */
export function observeRouterMount(pattern: string): ObservabilityMiddleware {
  return (req, _res, next) => {
    routerMounts.set(req, pattern);
    next();
  };
}

function requestOperation(req: ObservableRequest) {
  const method = HTTP_METHODS.has(req.method) ? req.method : 'OTHER';
  const path: unknown = req.route?.path;
  if (typeof path !== 'string') return { method, route: 'unmatched' };

  const prefix = routerMounts.get(req) ?? '';
  const route = prefix && path === '/' ? prefix : prefix + path;
  return { method, route };
}

function histogramLabels(status: number, method: string, route: string): string {
  const escaped = route.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('"', '\\"');
  return `status="${status}",method="${method}",route="${escaped}"`;
}

/**
 * Creates request tracking middleware, auth counters, and a Prometheus metrics renderer.
 */
export function createObservability(logger: Logger): Observability {
  const requestMetrics = createRequestMetrics();
  const authMetrics = createAuthMetrics();

  return {
    middleware: createMiddleware(logger, requestMetrics),
    metrics: (): string => renderMetrics(requestMetrics, authMetrics),
    authMetrics,
  };
}

function createRequestMetrics(): RequestMetrics {
  const counts: Map<string, HistogramEntry> = new Map();

  return {
    record(labels, duration): void {
      const entry = counts.get(labels) ?? {
        count: 0,
        sum: 0,
        buckets: BUCKETS.map((limit) => ({ limit, count: 0 })),
      };

      entry.count++;
      entry.sum += duration;
      for (const bucket of entry.buckets) {
        if (duration <= bucket.limit) {
          bucket.count++;
        }
      }

      counts.set(labels, entry);
    },

    entries() {
      return counts.entries();
    },
  };
}

function createAuthMetrics(): AuthMetrics {
  const authEvents: AuthEvents = {
    registrations: 0,
    loginSuccesses: 0,
    loginFailures: 0,
  };

  return {
    registered(): void {
      authEvents.registrations++;
    },
    loginSucceeded(): void {
      authEvents.loginSuccesses++;
    },
    loginRejected(): void {
      authEvents.loginFailures++;
    },
    snapshot(): AuthEvents {
      return { ...authEvents };
    },
  };
}

function createMiddleware(logger: Logger, requestMetrics: RequestMetrics): ObservabilityMiddleware {
  return function middleware(req, res, next): void {
    const requestId = randomUUID();
    const started = performance.now();
    req.requestId = requestId;
    res.setHeader('X-Request-ID', requestId);

    let recorded = false;

    function record(aborted: boolean): void {
      if (recorded) {
        return;
      }
      recorded = true;

      const duration = performance.now() - started;
      const status = aborted ? 499 : res.statusCode;

      const operation = requestOperation(req);
      requestMetrics.record(histogramLabels(status, operation.method, operation.route), duration);
      logger.info?.('HTTP request', {
        requestId,
        ...operation,
        status,
        durationMs: Number(duration.toFixed(2)),
      });
    }

    res.once('finish', () => record(false));
    res.once('close', () => record(!res.writableFinished));
    next();
  };
}

function renderMetrics(requestMetrics: RequestMetrics, authMetrics: AuthMetrics): string {
  const auth = authMetrics.snapshot();
  const memory = process.memoryUsage();
  const lines = [
    '# TYPE process_resident_memory_bytes gauge',
    `process_resident_memory_bytes ${memory.rss}`,
    '# TYPE nodejs_heap_size_used_bytes gauge',
    `nodejs_heap_size_used_bytes ${memory.heapUsed}`,
    '# TYPE nodejs_eventloop_utilization gauge',
    `nodejs_eventloop_utilization ${performance.eventLoopUtilization().utilization}`,
    '# TYPE users_registered_total counter',
    `users_registered_total ${auth.registrations}`,
    '# TYPE login_success_total counter',
    `login_success_total ${auth.loginSuccesses}`,
    '# TYPE login_failure_total counter',
    `login_failure_total ${auth.loginFailures}`,
    `# TYPE ${HISTOGRAM_METRIC} histogram`,
  ];

  for (const [labels, entry] of requestMetrics.entries()) {
    appendHistogram(lines, labels, entry);
  }

  return `${lines.join('\n')}\n`;
}

function appendHistogram(lines: string[], labels: string, entry: HistogramEntry): void {
  for (const { limit, count } of entry.buckets) {
    lines.push(`${HISTOGRAM_METRIC}_bucket{${labels},le="${limit / 1000}"} ${count}`);
  }
  lines.push(
    `${HISTOGRAM_METRIC}_bucket{${labels},le="+Inf"} ${entry.count}`,
    `${HISTOGRAM_METRIC}_count{${labels}} ${entry.count}`,
    `${HISTOGRAM_METRIC}_sum{${labels}} ${entry.sum / 1000}`,
  );
}
