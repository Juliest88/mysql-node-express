import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import type { NextFunction, Request, Response } from 'express';

export interface Logger {
  info?: (message: string, meta?: Record<string, unknown>) => void;
}

export interface HistogramEntry {
  count: number;
  sum: number;
  buckets: number[];
}

export interface AuthEvents {
  registrations: number;
  loginSuccesses: number;
  loginFailures: number;
}

export interface RequestMetrics {
  record: (status: number, duration: number) => void;
  entries: () => IterableIterator<[string, HistogramEntry]>;
}

export interface AuthMetrics {
  registered: () => void;
  loginSucceeded: () => void;
  loginRejected: () => void;
  snapshot: () => AuthEvents;
}

export type ObservableRequest = Request & { requestId?: string };

const BUCKETS = Object.freeze([5, 10, 25, 50, 100, 250, 500, 1000, 5000]);
const HISTOGRAM_METRIC = 'http_request_duration_seconds';

/**
 * Creates request tracking middleware, auth counters, and a Prometheus metrics renderer.
 *
 */
export function createObservability(logger: Logger) {
  const requestMetrics = createRequestMetrics();
  const authMetrics = createAuthMetrics();

  return {
    middleware: createMiddleware(logger, requestMetrics),
    metrics: () => renderMetrics(requestMetrics, authMetrics),
    authMetrics,
  };
}

function createRequestMetrics(): RequestMetrics {
  const counts: Map<string, HistogramEntry> = new Map();

  return {
    record(status, duration) {
      const key = String(status);
      const entry = counts.get(key) ?? {
        count: 0,
        sum: 0,
        buckets: BUCKETS.map(() => 0),
      };

      entry.count++;
      entry.sum += duration;
      BUCKETS.forEach((limit, index) => {
        if (duration <= limit) {
          entry.buckets[index]++;
        }
      });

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
    registered() {
      authEvents.registrations++;
    },
    loginSucceeded() {
      authEvents.loginSuccesses++;
    },
    loginRejected() {
      authEvents.loginFailures++;
    },
    snapshot() {
      return { ...authEvents };
    },
  };
}

function createMiddleware(
  logger: Logger,
  requestMetrics: RequestMetrics,
): (req: ObservableRequest, res: Response, next: NextFunction) => void {
  return function middleware(req, res, next) {
    const requestId = randomUUID();
    const started = performance.now();
    req.requestId = requestId;
    res.setHeader('X-Request-ID', requestId);

    let recorded = false;

    function record(aborted: boolean) {
      if (recorded) {
        return;
      }
      recorded = true;

      const duration = performance.now() - started;
      const status = aborted ? 499 : res.statusCode;

      requestMetrics.record(status, duration);
      logger.info?.('HTTP request', {
        requestId,
        method: req.method,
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

function appendHistogram(lines: string[], status: string, entry: HistogramEntry) {
  BUCKETS.forEach((limit, index) => {
    lines.push(
      `${HISTOGRAM_METRIC}_bucket{status="${status}",le="${limit / 1000}"} ${entry.buckets[index]}`,
    );
  });
  lines.push(
    `${HISTOGRAM_METRIC}_bucket{status="${status}",le="+Inf"} ${entry.count}`,
    `${HISTOGRAM_METRIC}_count{status="${status}"} ${entry.count}`,
    `${HISTOGRAM_METRIC}_sum{status="${status}"} ${entry.sum / 1000}`,
  );
}
