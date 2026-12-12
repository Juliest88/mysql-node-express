import { timingSafeEqual } from 'node:crypto';

import cors from 'cors';
import express from 'express';
import helmet from 'helmet';

import { createUserController } from './controllers/user.controller.js';
import { mountApiDocs } from './docs/api-docs.js';
import { createAuth } from './middleware/auth.middleware.js';
import { createErrorMiddleware } from './middleware/error.middleware.js';
import { createObservability } from './middleware/observability.js';
import { createRateLimiter } from './middleware/rate-limit.js';
import { createUserRouter } from './routes/user.route.js';
import { createUserService } from './services/user.service.js';
import HttpException from './utils/HttpException.utils.js';

/**
 * @typedef {Pick<Console, 'info' | 'warn' | 'error'>} AppLogger
 */
export function createApp({
  repository,
  passwords,
  tokens,
  logger = /** @type {AppLogger} */ (console),
  corsOrigins = [],
  trustProxy = /** @type {boolean | number | string | readonly string[]} */ (false),
  enableDocs = true,
  disableRateLimit = false,
  checkHealth,
  metricsToken,
  requestLimit = 100,
  redis = undefined,
}) {
  const app = express();

  app.disable('x-powered-by');
  if (trustProxy) {
    app.set('trust proxy', trustProxy);
  }

  const observability = createObservability(logger);
  app.use(observability.middleware);

  // Security & request parsing middleware
  app.use(helmet());
  app.use(cors({ origin: corsOrigins.length > 0 ? corsOrigins : false }));

  const skipRateLimit = () => disableRateLimit;
  // Probes and internal metrics must not exhaust the public API quota.
  if (metricsToken) {
    app.get('/metrics', (req, res) => {
      const expected = Buffer.from(`Bearer ${metricsToken}`);
      const provided = Buffer.from(req.get('authorization') ?? '');
      if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
        return res.sendStatus(401);
      }
      res.set('Cache-Control', 'no-store');
      res.type('text/plain').send(observability.metrics());
    });
  }

  const loginLimiter = createRateLimiter({
    limit: 10,
    skip: skipRateLimit,
    prefix: 'ratelimit:login:',
    redis,
  });
  const registerLimiter = createRateLimiter({
    limit: 5,
    skip: skipRateLimit,
    prefix: 'ratelimit:register:',
    redis,
  });

  // Liveness checks only the process; dependency readiness remains on /health.
  app.get('/live', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ status: 'ok' });
  });

  // Readiness check (before auth and the dependency-backed rate limiter).
  app.get('/health', async (_req, res, next) => {
    try {
      if (checkHealth) {
        await checkHealth();
      }
      res.json({ status: 'ok' });
    } catch (error) {
      logger.error('Dependency readiness check failed', { code: error?.code });
      next(new HttpException(503, 'Service unavailable'));
    }
  });

  app.use(
    createRateLimiter({
      limit: requestLimit,
      skip: skipRateLimit,
      prefix: 'ratelimit:global:',
      redis,
    }),
  );

  app.use(express.json({ limit: '32kb' }));

  // Optional API documentation
  if (enableDocs) {
    mountApiDocs(app);
  }

  // Domain routes
  const userService = createUserService({
    repository,
    passwords,
    tokens,
    authMetrics: observability.authMetrics,
  });
  const userController = createUserController(userService);
  const auth = createAuth({ repository, tokens });

  app.use('/api/v1/users', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.use(
    '/api/v1/users',
    createUserRouter({
      controller: userController,
      auth,
      loginLimiter,
      registerLimiter,
    }),
  );

  // 404 & centralized error handling
  app.use((_req, _res, next) => next(new HttpException(404, 'Endpoint Not Found')));
  app.use(createErrorMiddleware(logger));

  return app;
}
