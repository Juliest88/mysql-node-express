import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { timingSafeEqual } from 'node:crypto';
import { createUserController } from './controllers/user.controller.js';
import { mountApiDocs } from './docs/api-docs.js';
import { createAuth } from './middleware/auth.middleware.js';
import { createErrorMiddleware } from './middleware/error.middleware.js';
import { createObservability } from './middleware/observability.js';
import { createUserRouter } from './routes/user.route.js';
import { createUserService } from './services/user.service.js';
import HttpException from './utils/HttpException.utils.js';

const RATE_LIMIT_WINDOW_MS = 15 * 60_000;

function buildRateLimiter({ windowMs = RATE_LIMIT_WINDOW_MS, limit, skip }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip,
  });
}

/**
 * @typedef {Pick<Console, 'info' | 'warn' | 'error'>} AppLogger
 */
export function createApp({
  repository,
  passwords,
  tokens,
  logger = /** @type {AppLogger} */ (console),
  corsOrigins = [],
  trustProxy = false,
  enableDocs = true,
  disableRateLimit = false,
  checkHealth,
  metricsToken,
  requestLimit = 100,
}) {
  const app = express();

  app.disable('x-powered-by');
  const observability = createObservability(logger);
  app.use(observability.middleware);
  if (trustProxy) {
    app.set('trust proxy', trustProxy);
  }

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

  const loginLimiter = buildRateLimiter({ limit: 10, skip: skipRateLimit });
  const registerLimiter = buildRateLimiter({ limit: 5, skip: skipRateLimit });

  // Health check (before auth & API routes)
  app.get('/health', async (_req, res, next) => {
    try {
      if (checkHealth) {
        await checkHealth();
      }
      res.json({ status: 'ok' });
    } catch (error) {
      logger.error('Database readiness check failed', { code: error?.code });
      next(new HttpException(503, 'Service unavailable'));
    }
  });

  app.use(buildRateLimiter({ limit: requestLimit, skip: skipRateLimit }));

  app.use(express.json({ limit: '32kb' }));

  // Optional API documentation
  if (enableDocs) {
    mountApiDocs(app);
  }

  // Domain routes
  const userService = createUserService({ repository, passwords, tokens });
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
