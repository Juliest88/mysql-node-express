import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

export function createObservability(logger) {
  const counts = new Map();
  const buckets = [5, 10, 25, 50, 100, 250, 500, 1000, 5000];
  const authEvents = { registrations: 0, loginSuccesses: 0, loginFailures: 0 };
  const authMetrics = {
    registered: () => authEvents.registrations++,
    loginSucceeded: () => authEvents.loginSuccesses++,
    loginRejected: () => authEvents.loginFailures++,
  };
  function middleware(req, res, next) {
    const requestId = randomUUID();
    const started = performance.now();
    req.requestId = requestId;
    res.setHeader('X-Request-ID', requestId);
    let recorded = false;
    function record(aborted) {
      if (recorded) return;
      recorded = true;
      const duration = performance.now() - started;
      const status = aborted ? 499 : res.statusCode;
      const key = String(status);
      const entry = counts.get(key) ?? { count: 0, sum: 0, buckets: buckets.map(() => 0) };
      entry.count++;
      entry.sum += duration;
      buckets.forEach((limit, index) => {
        if (duration <= limit) entry.buckets[index]++;
      });
      counts.set(key, entry);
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
  }
  function metrics() {
    const lines = [
      '# TYPE users_registered_total counter',
      `users_registered_total ${authEvents.registrations}`,
      '# TYPE login_success_total counter',
      `login_success_total ${authEvents.loginSuccesses}`,
      '# TYPE login_failure_total counter',
      `login_failure_total ${authEvents.loginFailures}`,
      '# TYPE http_request_duration_seconds histogram',
    ];
    for (const [status, entry] of counts) {
      const name = 'http_request_duration_seconds';
      buckets.forEach((limit, index) =>
        lines.push(
          `${name}_bucket{status="${status}",le="${limit / 1000}"} ${entry.buckets[index]}`,
        ),
      );
      lines.push(
        `${name}_bucket{status="${status}",le="+Inf"} ${entry.count}`,
        `${name}_count{status="${status}"} ${entry.count}`,
        `${name}_sum{status="${status}"} ${entry.sum / 1000}`,
      );
    }
    return `${lines.join('\n')}\n`;
  }
  return { middleware, metrics, authMetrics };
}
