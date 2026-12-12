import { timingSafeEqual } from 'node:crypto';

import cors from 'cors';
import express from 'express';
import helmet from 'helmet';

import { createRefreshController } from './controllers/refresh-token.controller.js';
import { createUserController } from './controllers/user.controller.js';
import { mountApiDocs } from './docs/api-docs.js';
import { createAuth } from './middleware/auth.middleware.js';
import { createErrorMiddleware } from './middleware/error.middleware.js';
import { createObservability } from './middleware/observability.js';
import { createRateLimiter } from './middleware/rate-limit.js';
import { createUserRouter } from './routes/user.route.js';
import { createUserService } from './services/user.service.js';
import HttpException from './utils/HttpException.utils.js';

/** @typedef {Pick<Console, 'info' | 'warn' | 'error'>} AppLogger */
/** @typedef {import('./middleware/rate-limit.js').RedisClient} RedisClient */

/**
 * @typedef {import('./services/user.service.js').UserRepository &
 *   import('./middleware/auth.middleware.js').AuthDependencies['repository']} AppUserRepository
 */

/**
 * @typedef {import('./services/user.service.js').PasswordHasher} AppPasswordHasher
 */

/**
 * @typedef {import('./services/user.service.js').TokenSigner &
 *   import('./middleware/auth.middleware.js').AuthDependencies['tokens']} AppTokenService
 */

/**
 * @typedef {object} CreateAppOptions
 * @property {AppUserRepository} repository
 * @property {AppPasswordHasher} passwords
 * @property {AppTokenService} tokens
 * @property {ReturnType<typeof import('./services/refresh-token.service.js').createRefreshTokenService>} [refreshSessions]
 * @property {AppLogger} [logger]
 * @property {readonly string[]} [corsOrigins]
 * @property {boolean | number | string | readonly string[]} [trustProxy]
 * @property {boolean} [enableDocs]
 * @property {boolean} [disableRateLimit]
 * @property {() => Promise<unknown>} [checkHealth]
 * @property {string} [metricsToken]
 * @property {number} [requestLimit]
 * @property {RedisClient | null} [redis]
 */

const JSON_BODY_LIMIT = '32kb';
const LOGIN_RATE_LIMIT = 10;
const REGISTER_RATE_LIMIT = 5;
const REFRESH_RATE_LIMIT = 20;
const USERS_PATH = '/api/v1/users';

/** @satisfies {import('express').RequestHandler} */
function noStore(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

/**
 * Requires the expected Bearer token, compared in constant time.
 *
 * @param {string} metricsToken
 * @returns {import('express').RequestHandler}
 */
function requireMetricsToken(metricsToken) {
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
 * @param {import('express').Express} app
 * @param {object} options
 * @param {ReturnType<typeof createObservability>} options.observability
 * @param {AppLogger} options.logger
 * @param {string} [options.metricsToken]
 * @param {() => Promise<unknown>} [options.checkHealth]
 */
function mountProbes(app, { observability, logger, metricsToken, checkHealth }) {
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
        code: /** @type {{ code?: unknown } | null} */ (error)?.code,
      });
      next(new HttpException(503, 'Service unavailable'));
    }
  });
}

/**
 * Wires up the user service, controller, and routes.
 *
 * @param {import('express').Express} app
 * @param {object} options
 * @param {AppUserRepository} options.repository
 * @param {AppPasswordHasher} options.passwords
 * @param {AppTokenService} options.tokens
 * @param {CreateAppOptions['refreshSessions']} [options.refreshSessions]
 * @param {ReturnType<typeof createRateLimiter>} options.refreshLimiter
 * @param {ReturnType<typeof createObservability>['authMetrics']} options.authMetrics
 * @param {ReturnType<typeof createRateLimiter>} options.loginLimiter
 * @param {ReturnType<typeof createRateLimiter>} options.registerLimiter
 */
function mountUserApi(
  app,
  {
    repository,
    passwords,
    tokens,
    refreshSessions,
    authMetrics,
    loginLimiter,
    registerLimiter,
    refreshLimiter,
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
 * @param {CreateAppOptions} options
 * @returns {import('express').Express}
 */
export function createApp({
  repository,
  passwords,
  tokens,
  refreshSessions,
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

  /**
   * @param {string} name
   * @param {number} limit
   */
  const createLimiter = (name, limit) =>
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
