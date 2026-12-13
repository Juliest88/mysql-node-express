import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';

import type { CreateAppOptions } from './app.types.ts';
import { mountApiDocs } from './docs/api-docs.ts';
import { mountProbes } from './http/probes.ts';
import { createRateLimiters } from './http/rate-limiters.ts';
import { mountUserApi } from './http/user-api.ts';
import { JSON_BODY_LIMIT } from './shared/constants/http.constants.ts';
import { DEFAULT_REQUEST_LIMIT } from './shared/constants/rate-limit.constants.ts';
import { createErrorMiddleware } from './shared/middleware/error.middleware.ts';
import HttpException from './shared/utils/http-exception.utils.ts';

/**
 * Builds and configures the Express application instance.
 */
export function createApp({
  users,
  authentication,
  sessionAuth,
  loginAccountKeySecret,
  observability,
  logger = console,
  corsOrigins = [],
  trustProxy = false,
  enableDocs = true,
  disableRateLimit = false,
  checkHealth,
  metricsToken,
  requestLimit = DEFAULT_REQUEST_LIMIT,
  redis = undefined,
}: CreateAppOptions): Express {
  const app = express();

  app.disable('x-powered-by');
  if (trustProxy) {
    app.set('trust proxy', trustProxy);
  }

  // Order matters from here on.
  app.use(observability.middleware);
  app.use(helmet());
  app.use(
    cors({
      origin: corsOrigins.length > 0 ? [...corsOrigins] : false,
      exposedHeaders: ['Link', 'Retry-After', 'RateLimit', 'RateLimit-Policy', 'X-Request-ID'],
    }),
  );

  // Probes come before the limiter so they never consume the public API quota.
  mountProbes(app, { observability, logger, metricsToken, checkHealth });

  const { globalLimiter, createUserApiLimiters } = createRateLimiters({
    loginAccountKeySecret,
    redis,
    disableRateLimit,
    requestLimit,
  });

  app.use(globalLimiter);
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  if (enableDocs) {
    mountApiDocs(app);
  }

  mountUserApi(app, {
    users,
    authentication,
    sessionAuth,
    logger,
    ...createUserApiLimiters(),
  });

  app.use((_req, _res, next) => next(new HttpException(404, 'Endpoint Not Found')));
  app.use(createErrorMiddleware(logger));

  return app;
}
