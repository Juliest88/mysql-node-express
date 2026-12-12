import { timingSafeEqual } from 'node:crypto';

import cors from 'cors';
import type { Express, RequestHandler } from 'express';
import express from 'express';
import helmet from 'helmet';

import { createRefreshController } from './controllers/refresh-token.controller.ts';
import { createUserController } from './controllers/user.controller.ts';
import { mountApiDocs } from './docs/api-docs.ts';
import type { AuthDependencies } from './middleware/auth.middleware.ts';
import { createAuth } from './middleware/auth.middleware.ts';
import { createErrorMiddleware } from './middleware/error.middleware.ts';
import { createObservability } from './middleware/observability.ts';
import type { RedisClient } from './middleware/rate-limit.ts';
import { createRateLimiter } from './middleware/rate-limit.ts';
import { createUserRouter } from './routes/user.route.ts';
import type { createRefreshTokenService } from './services/refresh-token.service.ts';
import type { PasswordHasher, TokenSigner, UserRepository } from './services/user.service.ts';
import { createUserService } from './services/user.service.ts';
import HttpException from './utils/HttpException.utils.ts';

export type AppLogger = Pick<Console, 'info' | 'warn' | 'error'>;

export type { RedisClient };

export type AppUserRepository = UserRepository & AuthDependencies['repository'];

export type AppPasswordHasher = PasswordHasher;

export type AppTokenService = TokenSigner & AuthDependencies['tokens'];

export interface CreateAppOptions {
  repository: AppUserRepository;
  passwords: AppPasswordHasher;
  tokens: AppTokenService;
  refreshSessions?: ReturnType<typeof createRefreshTokenService>;
  logger?: AppLogger;
  corsOrigins?: readonly string[];
  trustProxy?: boolean | number | string | readonly string[];
  enableDocs?: boolean;
  disableRateLimit?: boolean;
  checkHealth?: () => Promise<unknown>;
  metricsToken?: string;
  requestLimit?: number;
  redis?: RedisClient | null;
}

const JSON_BODY_LIMIT = '32kb';
const LOGIN_RATE_LIMIT = 10;
const REGISTER_RATE_LIMIT = 5;
const REFRESH_RATE_LIMIT = 20;
const USERS_PATH = '/api/v1/users';

const noStore: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

/**
 * Requires the expected Bearer token, compared in constant time.
 *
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
 * Mounts the metrics, liveness, and readiness endpoints.
 *
 */
function mountProbes(
  app: Express,
  {
    observability,
    logger,
    metricsToken,
    checkHealth,
  }: {
    observability: ReturnType<typeof createObservability>;
    logger: AppLogger;
    metricsToken?: string;
    checkHealth?: () => Promise<unknown>;
  },
) {
  if (metricsToken) {
    app.get('/metrics', requireMetricsToken(metricsToken), noStore, (_req, res) => {
      res.type('text/plain').send(observability.metrics());
    });
  }

  // Liveness checks only the process; dependency readiness remains on /health.
  app.get('/live', noStore, (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/health', async (_req, res, next) => {
    try {
      await checkHealth?.();
      res.json({ status: 'ok' });
    } catch (error) {
      logger.error('Dependency readiness check failed', {
        code: (error as { code?: unknown } | null)?.code,
      });
      next(new HttpException(503, 'Service unavailable'));
    }
  });
}

/**
 * Wires up the user service, controller, and routes.
 *
 */
function mountUserApi(
  app: Express,
  {
    repository,
    passwords,
    tokens,
    refreshSessions,
    authMetrics,
    loginLimiter,
    registerLimiter,
    refreshLimiter,
  }: Pick<CreateAppOptions, 'repository' | 'passwords' | 'tokens' | 'refreshSessions'> & {
    authMetrics: ReturnType<typeof createObservability>['authMetrics'];
    loginLimiter: ReturnType<typeof createRateLimiter>;
    registerLimiter: ReturnType<typeof createRateLimiter>;
    refreshLimiter: ReturnType<typeof createRateLimiter>;
  },
) {
  const service = createUserService({
    repository,
    passwords,
    tokens,
    refreshSessions,
    authMetrics,
  });
  if (refreshSessions) {
    app.post(
      `${USERS_PATH}/refresh`,
      noStore,
      refreshLimiter,
      createRefreshController(refreshSessions),
    );
  }
  const router = createUserRouter({
    controller: createUserController(service),
    auth: createAuth({ repository, tokens }),
    loginLimiter,
    registerLimiter,
  });

  app.use(USERS_PATH, noStore, router);
}

/**
 * Builds and configures the Express application instance.
 *
 */
export function createApp({
  repository,
  passwords,
  tokens,
  refreshSessions,
  logger = console as AppLogger,
  corsOrigins = [],
  trustProxy = false as boolean | number | string | readonly string[],
  enableDocs = true,
  disableRateLimit = false,
  checkHealth,
  metricsToken,
  requestLimit = 100,
  redis = undefined,
}: CreateAppOptions): Express {
  const app = express();
  const observability = createObservability(logger);

  app.disable('x-powered-by');
  if (trustProxy) {
    app.set('trust proxy', trustProxy);
  }

  // Order matters from here on.
  app.use(observability.middleware);
  app.use(helmet());
  app.use(cors({ origin: corsOrigins.length > 0 ? [...corsOrigins] : false }));

  // Probes come before the limiter so they never consume the public API quota.
  mountProbes(app, { observability, logger, metricsToken, checkHealth });

  const createLimiter = (name: string, limit: number) =>
    createRateLimiter({
      limit,
      skip: () => disableRateLimit,
      prefix: `ratelimit:${name}:`,
      redis,
    });

  app.use(createLimiter('global', requestLimit));
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  if (enableDocs) {
    mountApiDocs(app);
  }

  mountUserApi(app, {
    repository,
    passwords,
    tokens,
    refreshSessions,
    authMetrics: observability.authMetrics,
    loginLimiter: createLimiter('login', LOGIN_RATE_LIMIT),
    registerLimiter: createLimiter('register', REGISTER_RATE_LIMIT),
    refreshLimiter: createLimiter('refresh', REFRESH_RATE_LIMIT),
  });

  app.use((_req, _res, next) => next(new HttpException(404, 'Endpoint Not Found')));
  app.use(createErrorMiddleware(logger));

  return app;
}
