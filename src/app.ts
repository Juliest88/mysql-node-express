import { timingSafeEqual } from 'node:crypto';

import cors from 'cors';
import express, { type Express, type RequestHandler } from 'express';
import helmet from 'helmet';

import type { CreateAppOptions } from './app.types.ts';
import { createAuthController } from './controllers/auth.controller.ts';
import { createUserController } from './controllers/user.controller.ts';
import { mountApiDocs } from './docs/api-docs.ts';
import { createAuth } from './middleware/auth.middleware.ts';
import { createErrorMiddleware } from './middleware/error.middleware.ts';
import type { Observability } from './middleware/observability.types.ts';
import { createRateLimiter } from './middleware/rate-limit.ts';
import { validate, validateLogin } from './middleware/validators/userValidator.middleware.ts';
import { createUserRouter } from './routes/user.route.ts';
import { safeErrorDiagnostics } from './utils/error-diagnostics.utils.ts';
import HttpException from './utils/HttpException.utils.ts';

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
  registerLimiter: RequestHandler;
  refreshLimiter: RequestHandler;
  logoutLimiter: RequestHandler;
}

const JSON_BODY_LIMIT = '32kb';
const LOGIN_RATE_LIMIT = 10;
const REGISTER_RATE_LIMIT = 5;
const REFRESH_RATE_LIMIT = 20;
const LOGOUT_RATE_LIMIT = 20;
const USERS_PATH = '/api/v1/users';
type RateLimitScope = 'global' | 'login' | 'register' | 'refresh' | 'logout';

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
    registerLimiter,
    refreshLimiter,
    logoutLimiter,
  }: UserApiOptions,
): void {
  const authController = createAuthController(authentication);
  app.post(
    `${USERS_PATH}/login`,
    noStore,
    loginLimiter,
    validateLogin,
    validate,
    authController.login,
  );
  app.post(`${USERS_PATH}/refresh`, noStore, refreshLimiter, authController.refresh);
  app.post(`${USERS_PATH}/logout`, noStore, logoutLimiter, authController.logout);

  app.use(
    USERS_PATH,
    noStore,
    createUserRouter({
      controller: createUserController(users),
      auth: createAuth(sessionAuth),
      registerLimiter,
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
    users,
    authentication,
    sessionAuth,
    loginLimiter: createLimiter('login', LOGIN_RATE_LIMIT),
    registerLimiter: createLimiter('register', REGISTER_RATE_LIMIT),
    refreshLimiter: createLimiter('refresh', REFRESH_RATE_LIMIT),
    logoutLimiter: createLimiter('logout', LOGOUT_RATE_LIMIT),
  });

  app.use((_req, _res, next) => next(new HttpException(404, 'Endpoint Not Found')));
  app.use(createErrorMiddleware(logger));

  return app;
}
