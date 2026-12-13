import type { Server } from 'node:http';
import { pathToFileURL } from 'node:url';

import type { Express } from 'express';

import { createApp } from './app.ts';
import { composeApplication } from './composition.ts';
import { ConfigError, loadConfig, readNodeEnv } from './config/index.ts';
import {
  createPasswordService,
  createTokenService,
} from './modules/auth/infrastructure/auth.adapters.ts';
import type { JwtOptions } from './modules/auth/infrastructure/auth.adapters.types.ts';
import { createRefreshTokenRepository } from './modules/auth/repositories/refresh-token.repository.ts';
import { RefreshTokenService } from './modules/auth/services/refresh-token.service.ts';
import { createUserRepository } from './modules/users/repositories/user.repository.ts';
import { createDatabase, DB_SCHEMA_NOT_READY } from './shared/db/index.ts';
import { createRedis } from './shared/infrastructure/redis.ts';
import { safeErrorDiagnostics } from './shared/utils/error-diagnostics.utils.ts';
import logger from './shared/utils/logger.utils.ts';

type DatabaseClient = ReturnType<typeof createDatabase>;

type ManagedRedisClient = ReturnType<typeof createRedis>;

interface AppConfig {
  port: number;
  bcryptRounds: number;
  jwt: JwtOptions;
  loginAccountKeySecret: string;
  db: Parameters<typeof createDatabase>[0];
  dbOperationTimeoutMs?: number;
  redisUrl?: string;
  corsOrigins?: readonly string[];
  trustProxy?: boolean | number | string | readonly string[];
  enableDocs?: boolean;
  metricsToken?: string;
  requestLimit?: number;
}

interface ShutdownOptions {
  server: Server;
  database: DatabaseClient;
  redis?: ManagedRedisClient;
  processRef?: NodeJS.Process;
  timeoutMs?: number;
}

interface MainOptions {
  config?: AppConfig;
  database?: DatabaseClient;
  registerShutdown?: (options: ShutdownOptions) => () => void;
  redis?: ManagedRedisClient;
  redisFactory?: typeof createRedis;
}

const SHUTDOWN_TIMEOUT_MS = 10_000;
const STARTUP_ACTIONS: Partial<Record<string, string>> = {
  [DB_SCHEMA_NOT_READY]: 'Run make migrate before deploying',
};
const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM'] as const;

type ShutdownSignal = (typeof SHUTDOWN_SIGNALS)[number];

/**
 * Starts the HTTP server and resolves once it is actively listening.
 */
export function startHttpServer(app: Express, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server: Server = app.listen(port, (error?: Error) => {
      if (error) {
        reject(error);
        return;
      }
      server.off('error', reject);
      resolve(server);
    });
    server.once('error', reject);
  });
}

/**
 * Closes all infrastructure clients and rethrows the first rejection, if any.
 */
async function closeDependencies(
  database: DatabaseClient,
  redis?: ManagedRedisClient,
): Promise<void> {
  // The async callback turns synchronous throws into rejections.
  const results = await Promise.allSettled(
    [database, redis].map(async (client) => client?.close()),
  );

  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
}

/**
 * Verifies readiness of required and optional backing services.
 */
async function checkReadiness(database: DatabaseClient, redis?: ManagedRedisClient): Promise<void> {
  await database.ready();
  await redis?.ready();
}

/**
 * Registers SIGINT and SIGTERM handlers for graceful server and dependency shutdown.
 */
export function registerShutdownHandlers({
  server,
  database,
  redis = undefined,
  processRef = process,
  timeoutMs = SHUTDOWN_TIMEOUT_MS,
}: ShutdownOptions): () => void {
  let shuttingDown = false;

  const finishShutdown = async (serverError?: Error): Promise<void> => {
    if (serverError) {
      logger.error('Error closing HTTP server', safeErrorDiagnostics(serverError));
      processRef.exitCode = 1;
    }

    try {
      await closeDependencies(database, redis);
      logger.info('Shutdown complete');
    } catch (error) {
      logger.error('Error closing dependencies', safeErrorDiagnostics(error));
      processRef.exitCode = 1;
    }
  };

  const shutdown = (signal: ShutdownSignal): void => {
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
    const listener = (): void => shutdown(signal);
    processRef.on(signal, listener);
    return { signal, listener };
  });

  return (): void => {
    for (const { signal, listener } of listeners) {
      processRef.off(signal, listener);
    }
  };
}

/**
 * Builds the Express app from configuration and connected infrastructure.
 */
async function buildApp(
  config: AppConfig,
  database: DatabaseClient,
  redis?: ManagedRedisClient,
): Promise<Express> {
  const { corsOrigins, trustProxy, enableDocs, metricsToken, requestLimit } = config;

  const tokens = createTokenService(config.jwt);
  const refreshSessions = new RefreshTokenService({
    repository: createRefreshTokenRepository(database),
    tokens,
  });

  const services = composeApplication({
    passwords: await createPasswordService(config.bcryptRounds),
    tokens,
    refreshSessions,
    repository: createUserRepository(database),
    logger,
  });
  return createApp({
    ...services,
    loginAccountKeySecret: config.loginAccountKeySecret,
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
 */
export async function main({
  config = loadConfig(),
  database = createDatabase(config.db, { timeoutMs: config.dbOperationTimeoutMs }),
  registerShutdown = registerShutdownHandlers,
  redis = undefined,
  redisFactory = createRedis,
}: MainOptions = {}): Promise<Server> {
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
    await closeDependencies(database, redis).catch((closeError) => {
      logger.error('Startup cleanup failed', startupErrorContext(closeError, process.env.NODE_ENV));
    });
    throw error;
  }
}

/**
 * Logs startup failures while hiding detailed error messages in production.
 */
export function startupErrorContext(error: unknown, nodeEnv: string | undefined) {
  const diagnostics = safeErrorDiagnostics(error);
  let production = true;
  try {
    production = readNodeEnv(nodeEnv) === 'production';
  } catch {
    // Invalid NODE_ENV must not mask the startup failure or expose configuration details.
  }
  const code = 'code' in diagnostics ? diagnostics.code : undefined;

  return {
    ...diagnostics,
    action: typeof code === 'string' ? STARTUP_ACTIONS[code] : undefined,
    ...(!production && error instanceof ConfigError && { message: error.message }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    logger.error('Startup failed', startupErrorContext(error, process.env.NODE_ENV));
    process.exitCode = 1;
  });
}
