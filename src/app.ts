import { timingSafeEqual } from 'node:crypto';

import cors from 'cors';
import express, { type Express, type RequestHandler } from 'express';
import helmet from 'helmet';

import type { CreateAppOptions } from './app.types.ts';
import { mountApiDocs } from './docs/api-docs.ts';
import { createAuthController } from './modules/auth/controllers/auth.controller.ts';
import { createAuth } from './modules/auth/middleware/auth.middleware.ts';
import type { AuthenticatedRequest } from './modules/auth/middleware/auth.middleware.types.ts';
import { createLoginAccountLimiter } from './modules/auth/middleware/login-account-limit.ts';
import { mountAuthRoutes } from './modules/auth/routes/auth.route.ts';
import { createUserController } from './modules/users/controllers/user.controller.ts';
import { createUserRouter } from './modules/users/routes/user.route.ts';
import { rateLimitPrefix, type RateLimitScope } from './shared/constants/rate-limit.ts';
import { createErrorMiddleware } from './shared/middleware/error.middleware.ts';
import { observeRouterMount } from './shared/middleware/observability.ts';
import type { Observability } from './shared/middleware/observability.types.ts';
import { createRateLimiter } from './shared/middleware/rate-limit.ts';
import { safeErrorDiagnostics } from './shared/utils/error-diagnostics.utils.ts';
import HttpException from './shared/utils/HttpException.utils.ts';

interface ProbesOptions {
  observability: Observability;
  logger: NonNullable<CreateAppOptions['logger']>;
  metricsToken?: string;
  checkHealth?: () => Promise<unknown>;
}

interface UserApiOptions extends Pick<
  CreateAppOptions,
  'users' | 'authentication' | 'sessionAuth'
> {
  loginLimiter: RequestHandler;
  loginAccountLimiter: RequestHandler;
  registerLimiter: RequestHandler;
  refreshLimiter: RequestHandler;
  logoutLimiter: RequestHandler;
  authenticatedLimiter: RequestHandler;
  logger: NonNullable<CreateAppOptions['logger']>;
}

const JSON_BODY_LIMIT = '32kb';
const LOGIN_RATE_LIMIT = 10;
const REGISTER_RATE_LIMIT = 5;
const REFRESH_RATE_LIMIT = 20;
const LOGOUT_RATE_LIMIT = 20;
const USERS_PATH = '/api/v1/users';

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

  let pendingReadiness: Promise<unknown> | undefined;
  let lastReadiness: Promise<unknown> | undefined;
  let checkedAt = -Infinity;
  const readinessTtlMs = 250;
  function checkReadiness() {
    if (pendingReadiness) return pendingReadiness;
    if (lastReadiness && performance.now() - checkedAt < readinessTtlMs) return lastReadiness;
    pendingReadiness = Promise.resolve()
      .then(() => checkHealth?.())
      .finally(() => {
        checkedAt = performance.now();
        pendingReadiness = undefined;
      });
    lastReadiness = pendingReadiness;
    return pendingReadiness;
  }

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

/**
 * Wires up the user service, controller, and routes.
 */
function mountUserApi(
  app: Express,
  {
    users,
    authentication,
    sessionAuth,
    loginLimiter,
    loginAccountLimiter,
    registerLimiter,
    refreshLimiter,
    logoutLimiter,
    authenticatedLimiter,
    logger,
  }: UserApiOptions,
): void {
  mountAuthRoutes(app, USERS_PATH, {
    controller: createAuthController(authentication),
    noStore,
    loginLimiter,
    loginAccountLimiter,
    refreshLimiter,
    logoutLimiter,
  });

  app.use(
    USERS_PATH,
    observeRouterMount(USERS_PATH),
    noStore,
    createUserRouter({
      controller: createUserController(users, logger),
      auth: createAuth(sessionAuth),
      registerLimiter,
      authenticatedLimiter,
    }),
  );
}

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
  requestLimit = 100,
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

  const createLimiter = (
    name: RateLimitScope,
    limit: number,
    keyGenerator?: Parameters<typeof createRateLimiter>[0]['keyGenerator'],
  ): RequestHandler =>
    createRateLimiter({
      limit,
      skip: () => disableRateLimit,
      prefix: rateLimitPrefix(name),
      identifier: name,
      keyGenerator,
      redis,
    });

  app.use(createLimiter('global', requestLimit));
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  if (enableDocs) {
    mountApiDocs(app);
  }

  mountUserApi(app, {
    users,
    authentication,
    sessionAuth,
    logger,
    loginLimiter: createLimiter('login', LOGIN_RATE_LIMIT),
    loginAccountLimiter: createLoginAccountLimiter({
      secret: loginAccountKeySecret,
      redis,
      skip: () => disableRateLimit,
    }),
    registerLimiter: createLimiter('register', REGISTER_RATE_LIMIT),
    refreshLimiter: createLimiter('refresh', REFRESH_RATE_LIMIT),
    logoutLimiter: createLimiter('logout', LOGOUT_RATE_LIMIT),
    authenticatedLimiter: createLimiter('authenticated', requestLimit, (req) => {
      // The router always runs authentication before this limiter.
      const { currentUser } = req as AuthenticatedRequest & {
        currentUser: NonNullable<AuthenticatedRequest['currentUser']>;
      };
      return String(currentUser.id);
    }),
  });

  app.use((_req, _res, next) => next(new HttpException(404, 'Endpoint Not Found')));
  app.use(createErrorMiddleware(logger));

  return app;
}
