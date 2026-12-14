import { createAuthMetrics, createRequestMetrics } from './observability.metrics.ts';
import { createMiddleware } from './observability.middleware.ts';
import { renderMetrics } from './observability.prometheus.ts';
import type { Logger, Observability } from './observability.types.ts';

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
