import { readFileSync } from 'node:fs';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';
import { createUserRouter } from './routes/user.route.js';
import { createUserController } from './controllers/user.controller.js';
import { createUserService } from './services/user.service.js';
import { createAuth } from './middleware/auth.middleware.js';
import HttpException from './utils/HttpException.utils.js';
import { createErrorMiddleware } from './middleware/error.middleware.js';

const openApiSpec = JSON.parse(
  readFileSync(new URL('./config/openapi.json', import.meta.url), 'utf8'),
);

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

export function createApp({
  repository,
  passwords,
  tokens,
  logger = console,
  corsOrigins = [],
  trustProxy = false,
  enableDocs = true,
  disableRateLimit = false,
  checkHealth,
}) {
  const app = express();

  app.disable('x-powered-by');
  if (trustProxy) {
    app.set('trust proxy', trustProxy);
  }

  // Security & request parsing middleware
  app.use(helmet());
  app.use(cors({ origin: corsOrigins.length > 0 ? corsOrigins : false }));

  const skipRateLimit = () => disableRateLimit;
  app.use(buildRateLimiter({ limit: 100, skip: skipRateLimit }));
  app.use(express.json({ limit: '32kb' }));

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

  // Optional API documentation
  if (enableDocs) {
    app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));
  }

  // Domain routes
  const userService = createUserService({ repository, passwords, tokens });
  const userController = createUserController(userService);
  const auth = createAuth({ repository, tokens });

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
