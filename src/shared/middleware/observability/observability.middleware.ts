import { randomUUID } from 'node:crypto';
import { METHODS } from 'node:http';
import { performance } from 'node:perf_hooks';

import type {
  Logger,
  ObservabilityMiddleware,
  ObservableRequest,
  RequestMetrics,
} from './observability.types.ts';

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

export function createMiddleware(
  logger: Logger,
  requestMetrics: RequestMetrics,
): ObservabilityMiddleware {
  return function middleware(req, res, next): void {
    const requestId = randomUUID();
    const started = performance.now();
    req.requestId = requestId;
    res.setHeader('X-Request-ID', requestId);

    requestMetrics.start();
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
