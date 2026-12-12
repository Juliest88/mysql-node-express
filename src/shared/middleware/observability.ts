import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import type {
  AuthEvents,
  AuthMetrics,
  Observability,
  ObservabilityMiddleware,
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
  record: (status: number, duration: number) => void;
  entries: () => IterableIterator<[string, HistogramEntry]>;
}

const BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1000, 5000] as const;
const HISTOGRAM_METRIC = 'http_request_duration_seconds';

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
    record(status, duration): void {
      const key = String(status);
      const entry = counts.get(key) ?? {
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

      counts.set(key, entry);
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

      requestMetrics.record(status, duration);
      // Express's route path is a registration template. req.path and req.baseUrl
      // can contain user input, so neither is a safe fallback.
      const template: unknown = req.route?.path;
      logger.info?.('HTTP request', {
        requestId,
        method: req.method,
        route: typeof template === 'string' ? template : undefined,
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
  const lines = [
    '# TYPE users_registered_total counter',
    `users_registered_total ${auth.registrations}`,
    '# TYPE login_success_total counter',
    `login_success_total ${auth.loginSuccesses}`,
    '# TYPE login_failure_total counter',
    `login_failure_total ${auth.loginFailures}`,
    `# TYPE ${HISTOGRAM_METRIC} histogram`,
  ];

  for (const [status, entry] of requestMetrics.entries()) {
    appendHistogram(lines, status, entry);
  }

  return `${lines.join('\n')}\n`;
}

function appendHistogram(lines: string[], status: string, entry: HistogramEntry): void {
  for (const { limit, count } of entry.buckets) {
    lines.push(`${HISTOGRAM_METRIC}_bucket{status="${status}",le="${limit / 1000}"} ${count}`);
  }
  lines.push(
    `${HISTOGRAM_METRIC}_bucket{status="${status}",le="+Inf"} ${entry.count}`,
    `${HISTOGRAM_METRIC}_count{status="${status}"} ${entry.count}`,
    `${HISTOGRAM_METRIC}_sum{status="${status}"} ${entry.sum / 1000}`,
  );
}
