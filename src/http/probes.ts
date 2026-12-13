import { timingSafeEqual } from 'node:crypto';

import type { Express, RequestHandler } from 'express';

import type { ProbesOptions } from '../app.types.ts';
import { READINESS_TTL_MS } from '../shared/constants/http.constants.ts';
import { noStore } from '../shared/middleware/no-store.ts';
import { safeErrorDiagnostics } from '../shared/utils/error-diagnostics.utils.ts';
import HttpException from '../shared/utils/http-exception.utils.ts';

/**
 * Requires the expected Bearer token, compared in constant time.
 */
function requireMetricsToken(metricsToken: string): RequestHandler {
  const expected = Buffer.from(`Bearer ${metricsToken}`);

  return (req, res, next) => {
    const provided = Buffer.from(req.get('authorization') ?? '');

    if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
      return res.sendStatus(401);
    }
    next();
  };
}

/**
 * Shares one in-flight readiness check and reuses its outcome for a short TTL.
 */
function createReadinessCheck(checkHealth: ProbesOptions['checkHealth']) {
  let pendingReadiness: Promise<unknown> | undefined;
  let lastReadiness: Promise<unknown> | undefined;
  let checkedAt = -Infinity;
  return (): Promise<unknown> => {
    if (pendingReadiness) return pendingReadiness;
    if (lastReadiness && performance.now() - checkedAt < READINESS_TTL_MS) return lastReadiness;
    pendingReadiness = Promise.resolve()
      .then(() => checkHealth?.())
      .finally(() => {
        checkedAt = performance.now();
        pendingReadiness = undefined;
      });
    lastReadiness = pendingReadiness;
    return pendingReadiness;
  };
}

/**
 * Mounts the metrics, liveness, and readiness endpoints.
 */
export function mountProbes(
  app: Express,
  { observability, logger, metricsToken, checkHealth }: ProbesOptions,
): void {
  if (metricsToken) {
    app.get('/metrics', requireMetricsToken(metricsToken), noStore, (_req, res) => {
      res.type('text/plain').send(observability.metrics());
    });
  }

  // Liveness checks only the process; dependency readiness remains on /health.
  app.get('/live', noStore, (_req, res) => {
    res.json({ status: 'ok' });
  });

  const checkReadiness = createReadinessCheck(checkHealth);

  app.get('/health', noStore, async (_req, res, next) => {
    try {
      await checkReadiness();
      res.json({ status: 'ok' });
    } catch (error) {
      logger.error('Dependency readiness check failed', safeErrorDiagnostics(error));
      next(new HttpException(503, 'Service unavailable'));
    }
  });
}
