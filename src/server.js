import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

import { createApp } from './app.js';
import { loadConfig } from './config/index.js';
import { createDatabase, DB_SCHEMA_NOT_READY } from './db/index.js';
import { createRedis } from './infrastructure/redis.js';
import { createRefreshTokenRepository } from './repositories/refresh-token.repository.js';
import { createUserRepository } from './repositories/user.repository.js';
import { createRefreshTokenService } from './services/refresh-token.service.js';
import logger from './utils/logger.utils.js';

/** @typedef {import('./middleware/auth.middleware.js').TokenPayload} TokenPayload */
/** @typedef {ReturnType<typeof createDatabase>} DatabaseClient */
/** @typedef {ReturnType<typeof createRedis>} ManagedRedisClient */

/**
 * @typedef {object} JwtOptions
 * @property {string} secret
 * @property {jwt.Algorithm} algorithm
 * @property {jwt.SignOptions['expiresIn']} expiresIn
 */

/**
 * @typedef {object} AppConfig
 * @property {number} port
 * @property {number} bcryptRounds
 * @property {JwtOptions} jwt
 * @property {Parameters<typeof createDatabase>[0]} db
 * @property {number} [dbOperationTimeoutMs]
 * @property {string} [redisUrl]
 * @property {readonly string[]} [corsOrigins]
 * @property {boolean | number | string | readonly string[]} [trustProxy]
 * @property {boolean} [enableDocs]
 * @property {string} [metricsToken]
 * @property {number} [requestLimit]
 */

/**
 * @typedef {object} ShutdownOptions
 * @property {import('node:http').Server} server
 * @property {DatabaseClient} database
 * @property {ManagedRedisClient} [redis]
 * @property {NodeJS.Process} [processRef]
 * @property {number} [timeoutMs]
 */

/**
 * @typedef {object} MainOptions
 * @property {AppConfig} [config]
 * @property {DatabaseClient} [database]
 * @property {(options: ShutdownOptions) => () => void} [registerShutdown]
 * @property {ManagedRedisClient} [redis]
 * @property {typeof createRedis} [redisFactory]
 */

const SHUTDOWN_TIMEOUT_MS = 10_000;
const STARTUP_ACTIONS = Object.freeze({
  [DB_SCHEMA_NOT_READY]: 'Run make migrate before deploying',
});
const SHUTDOWN_SIGNALS = /** @type {const} */ (['SIGINT', 'SIGTERM']);

/** @param {unknown} error */
const errorMessage = (error) => /** @type {{ message?: unknown } | null} */ (error)?.message;

/**
 * Creates a bcrypt password hashing and constant-time comparison service.
 *
 * @param {number} rounds
 */
export async function createPasswordService(rounds) {
  // Compared against when there is no stored hash, to keep login timing uniform.
  const dummyHash = await bcrypt.hash(randomBytes(32).toString('hex'), rounds);

  return {
    /** @param {string} password */
    hash: (password) => bcrypt.hash(password, rounds),
    /**
     * @param {string} password
     * @param {string | undefined} hash
     */
    compare: (password, hash) => bcrypt.compare(password, hash ?? dummyHash),
  };
}

/**
 * Creates a JWT signing and verification service.
 *
 * @param {JwtOptions} options
 */
export function createTokenService({ secret, algorithm, expiresIn }) {
  return {
    /**
     * @param {number} id
     * @param {number} [authVersion]
     * @returns {string}
     */
    sign(id, authVersion) {
      const subject = String(id);
      return jwt.sign(
        { sub: subject, user_id: subject, ...(authVersion !== undefined && { av: authVersion }) },
        secret,
        { algorithm, expiresIn },
      );
    },

    /**
     * @param {string} token
     * @returns {TokenPayload}
     */
    verify(token) {
      return /** @type {TokenPayload} */ (jwt.verify(token, secret, { algorithms: [algorithm] }));
    },
  };
}

/**
 * Starts the HTTP server and resolves once it is actively listening.
 *
 * @param {import('express').Express} app
 * @param {number} port
 * @returns {Promise<import('node:http').Server>}
 */
export function startHttpServer(app, port) {
  return new Promise((resolve, reject) => {
    const server = /** @type {import('node:http').Server} */ (
      app.listen(port, () => {
        server.off('error', reject);
        resolve(server);
      })
    );
    server.once('error', reject);
  });
}

/**
 * Closes all infrastructure clients and rethrows the first rejection, if any.
 *
 * @param {DatabaseClient} database
 * @param {ManagedRedisClient} [redis]
 */
async function closeDependencies(database, redis) {
  // The async callback turns synchronous throws into rejections.
  const results = await Promise.allSettled(
    [database, redis].map(async (client) => client?.close()),
  );
  const failed = results.find((result) => result.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
}

/**
 * Verifies readiness of required and optional backing services.
 *
 * @param {DatabaseClient} database
 * @param {ManagedRedisClient} [redis]
 */
async function checkReadiness(database, redis) {
  await database.ready();
  await redis?.ready();
}

/**
 * Registers SIGINT and SIGTERM handlers for graceful server and dependency shutdown.
 *
 * @param {ShutdownOptions} options
 * @returns {() => void}
 */
export function registerShutdownHandlers({
  server,
  database,
  redis = undefined,
  processRef = process,
  timeoutMs = SHUTDOWN_TIMEOUT_MS,
}) {
  let shuttingDown = false;

  /** @param {Error} [serverError] */
  const finishShutdown = async (serverError) => {
    if (serverError) {
      logger.error('Error closing HTTP server', { message: serverError.message });
      processRef.exitCode = 1;
    }

    try {
      await closeDependencies(database, redis);
      logger.info('Shutdown complete');
    } catch (error) {
      logger.error('Error closing dependencies', { message: errorMessage(error) });
      processRef.exitCode = 1;
    }
  };

  /** @param {string} signal */
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;

    logger.info(`Received ${signal}, shutting down gracefully...`);

    const forceExitTimer = setTimeout(() => {
      logger.error('Graceful shutdown timed out, forcing exit');
      processRef.exit(1);
    }, timeoutMs).unref();

    server.closeIdleConnections?.();
    server.close(async (serverError) => {
      try {
        await finishShutdown(serverError);
      } finally {
        clearTimeout(forceExitTimer);
      }
    });
  };

  const listeners = SHUTDOWN_SIGNALS.map((signal) => {
    const listener = () => shutdown(signal);
    processRef.on(signal, listener);
    return { signal, listener };
  });

  return () => {
    for (const { signal, listener } of listeners) {
      processRef.off(signal, listener);
    }
  };
}

/**
 * Builds the Express app from configuration and connected infrastructure.
 *
 * @param {AppConfig} config
 * @param {DatabaseClient} database
 * @param {ManagedRedisClient} [redis]
 */
async function buildApp(config, database, redis) {
  const { corsOrigins, trustProxy, enableDocs, metricsToken, requestLimit } = config;

  const tokens = createTokenService(config.jwt);
  const refreshSessions = createRefreshTokenService({
    repository: createRefreshTokenRepository(database),
    tokens,
  });

  return createApp({
    passwords: await createPasswordService(config.bcryptRounds),
    tokens,
    refreshSessions,
    repository: createUserRepository(database.query),
    checkHealth: () => checkReadiness(database, redis),
    logger,
    redis,
    corsOrigins,
    trustProxy,
    enableDocs,
    metricsToken,
    requestLimit,
  });
}

/**
 * Bootstraps infrastructure dependencies, creates the Express app, and starts listening.
 *
 * @param {MainOptions} [options]
 * @returns {Promise<import('node:http').Server>}
 */
export async function main({
  config = loadConfig(),
  database = createDatabase(config.db, { timeoutMs: config.dbOperationTimeoutMs }),
  registerShutdown = registerShutdownHandlers,
  redis = undefined,
  redisFactory = createRedis,
} = {}) {
  try {
    redis ??= config.redisUrl ? redisFactory({ url: config.redisUrl, logger }) : undefined;
    await redis?.connect();
    await checkReadiness(database, redis);

    const app = await buildApp(config, database, redis);
    const server = await startHttpServer(app, config.port);
    logger.info(`Server running on port ${config.port}`);

    registerShutdown({ server, database, redis });
    return server;
  } catch (error) {
    await closeDependencies(database, redis).catch(() => {});
    throw error;
  }
}

/**
 * Logs startup failures while hiding detailed error messages in production.
 *
 * @param {unknown} error
 */
function logStartupError(error) {
  const err = /** @type {{ name?: unknown, code?: unknown } | null} */ (error);
  logger.error('Startup failed', {
    name: err?.name,
    code: err?.code,
    action: STARTUP_ACTIONS[/** @type {string} */ (err?.code)],
    ...(process.env.NODE_ENV !== 'production' && { message: errorMessage(error) }),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    logStartupError(error);
    process.exitCode = 1;
  });
}
