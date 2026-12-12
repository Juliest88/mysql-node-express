import { timingSafeEqual } from 'node:crypto';

import cors from 'cors';
import express, { type Express, type RequestHandler } from 'express';
import helmet from 'helmet';

import type { CreateAppOptions } from './app.types.ts';
import { createRefreshController } from './controllers/refresh-token.controller.ts';
import { createUserController } from './controllers/user.controller.ts';
import { mountApiDocs } from './docs/api-docs.ts';
import { createAuth } from './middleware/auth.middleware.ts';
import { createErrorMiddleware } from './middleware/error.middleware.ts';
import { createObservability } from './middleware/observability.ts';
import type { Observability } from './middleware/observability.types.ts';
import { createRateLimiter } from './middleware/rate-limit.ts';
import { createUserRouter } from './routes/user.route.ts';
import { UserService } from './services/user.service.ts';
import HttpException from './utils/HttpException.utils.ts';

interface ProbesOptions {
  observability: Observability;
  logger: NonNullable<CreateAppOptions['logger']>;
  metricsToken?: string;
  checkHealth?: () => Promise<unknown>;
}

interface UserApiOptions extends Pick<
  CreateAppOptions,
  'repository' | 'passwords' | 'tokens' | 'refreshSessions'
> {
  authMetrics: Observability['authMetrics'];
  loginLimiter: RequestHandler;
  registerLimiter: RequestHandler;
  refreshLimiter: RequestHandler;
}

const JSON_BODY_LIMIT = '32kb';
const LOGIN_RATE_LIMIT = 10;
const REGISTER_RATE_LIMIT = 5;
const REFRESH_RATE_LIMIT = 20;
const USERS_PATH = '/api/v1/users';
type RateLimitScope = 'global' | 'login' | 'register' | 'refresh';

const noStore: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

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
 * Mounts the metrics, liveness, and readiness endpoints.
 */
function mountProbes(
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

  app.get('/health', noStore, async (_req, res, next) => {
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
  }: UserApiOptions,
): void {
  const service = new UserService({
    repository,
    passwords,
    tokens,
    refreshSessions,
    authMetrics,
  });

  // Register before the user router so its middleware and routes can't intercept /refresh.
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
 */
export function createApp({
  repository,
  passwords,
  tokens,
  refreshSessions,
  logger = console,
  corsOrigins = [],
  trustProxy = false,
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

  const createLimiter = (name: RateLimitScope, limit: number): RequestHandler =>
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
