import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

/**
 * @typedef {object} Logger
 * @property {(message: string, meta?: Record<string, unknown>) => void} [info]
 */

/**
 * @typedef {object} HistogramEntry
 * @property {number} count
 * @property {number} sum
 * @property {number[]} buckets
 */

/**
 * @typedef {object} AuthEvents
 * @property {number} registrations
 * @property {number} loginSuccesses
 * @property {number} loginFailures
 */

/**
 * @typedef {object} RequestMetrics
 * @property {(status: number, duration: number) => void} record
 * @property {() => IterableIterator<[string, HistogramEntry]>} entries
 */

/**
 * @typedef {object} AuthMetrics
 * @property {() => void} registered
 * @property {() => void} loginSucceeded
 * @property {() => void} loginRejected
 * @property {() => AuthEvents} snapshot
 */

/** @typedef {import('express').Request & { requestId?: string }} ObservableRequest */

const BUCKETS = Object.freeze([5, 10, 25, 50, 100, 250, 500, 1000, 5000]);
const HISTOGRAM_METRIC = 'http_request_duration_seconds';

/**
 * Creates request tracking middleware, auth counters, and a Prometheus metrics renderer.
 *
 * @param {Logger} logger
 */
export function createObservability(logger) {
  const requestMetrics = createRequestMetrics();
  const authMetrics = createAuthMetrics();

  return {
    middleware: createMiddleware(logger, requestMetrics),
    metrics: () => renderMetrics(requestMetrics, authMetrics),
    authMetrics,
  };
}

/**
 * @returns {RequestMetrics}
 */
function createRequestMetrics() {
  /** @type {Map<string, HistogramEntry>} */
  const counts = new Map();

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

/**
 * @returns {AuthMetrics}
 */
function createAuthMetrics() {
  /** @type {AuthEvents} */
  const authEvents = {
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

/**
 * @param {Logger} logger
 * @param {RequestMetrics} requestMetrics
 * @returns {(req: ObservableRequest, res: import('express').Response, next: import('express').NextFunction) => void}
 */
function createMiddleware(logger, requestMetrics) {
  return function middleware(req, res, next) {
    const requestId = randomUUID();
    const started = performance.now();
    req.requestId = requestId;
    res.setHeader('X-Request-ID', requestId);

    let recorded = false;

    /**
     * @param {boolean} aborted
     */
    function record(aborted) {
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

/**
 * @param {RequestMetrics} requestMetrics
 * @param {AuthMetrics} authMetrics
 * @returns {string}
 */
function renderMetrics(requestMetrics, authMetrics) {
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

/**
 * @param {string[]} lines
 * @param {string} status
 * @param {HistogramEntry} entry
 */
function appendHistogram(lines, status, entry) {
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
