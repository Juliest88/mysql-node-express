import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { pathToFileURL } from 'node:url';

import bcrypt from 'bcryptjs';
import type { Express } from 'express';
import jwt from 'jsonwebtoken';

import { createApp } from './app.ts';
import { loadConfig } from './config/index.ts';
import { createDatabase, DB_SCHEMA_NOT_READY } from './db/index.ts';
import { createRedis } from './infrastructure/redis.ts';
import type { TokenPayload } from './middleware/auth.middleware.ts';
import { createRefreshTokenRepository } from './repositories/refresh-token.repository.ts';
import { createUserRepository } from './repositories/user.repository.ts';
import { createRefreshTokenService } from './services/refresh-token.service.ts';
import logger from './utils/logger.utils.ts';

export type { TokenPayload };

export type DatabaseClient = ReturnType<typeof createDatabase>;

export type ManagedRedisClient = ReturnType<typeof createRedis>;

export interface JwtOptions {
  secret: string;
  algorithm: jwt.Algorithm;
  expiresIn: jwt.SignOptions['expiresIn'];
}

export interface AppConfig {
  port: number;
  bcryptRounds: number;
  jwt: JwtOptions;
  db: Parameters<typeof createDatabase>[0];
  dbOperationTimeoutMs?: number;
  redisUrl?: string;
  corsOrigins?: readonly string[];
  trustProxy?: boolean | number | string | readonly string[];
  enableDocs?: boolean;
  metricsToken?: string;
  requestLimit?: number;
}

export interface ShutdownOptions {
  server: Server;
  database: DatabaseClient;
  redis?: ManagedRedisClient;
  processRef?: NodeJS.Process;
  timeoutMs?: number;
}

export interface MainOptions {
  config?: AppConfig;
  database?: DatabaseClient;
  registerShutdown?: (options: ShutdownOptions) => () => void;
  redis?: ManagedRedisClient;
  redisFactory?: typeof createRedis;
}

const SHUTDOWN_TIMEOUT_MS = 10_000;
const STARTUP_ACTIONS: Readonly<Partial<Record<string, string>>> = Object.freeze({
  [DB_SCHEMA_NOT_READY]: 'Run make migrate before deploying',
});
const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM'] as const;

const errorMessage = (error: unknown) => (error as { message?: unknown } | null)?.message;

/**
 * Creates a bcrypt password hashing and constant-time comparison service.
 *
 */
export async function createPasswordService(rounds: number) {
  // Compared against when there is no stored hash, to keep login timing uniform.
  const dummyHash = await bcrypt.hash(randomBytes(32).toString('hex'), rounds);

  return {
    hash: (password: string) => bcrypt.hash(password, rounds),

    compare: (password: string, hash: string | undefined) =>
      bcrypt.compare(password, hash ?? dummyHash),
  };
}

/**
 * Creates a JWT signing and verification service.
 *
 */
export function createTokenService({ secret, algorithm, expiresIn }: JwtOptions) {
  return {
    sign(id: number, authVersion?: number): string {
      const subject = String(id);
      return jwt.sign(
        { sub: subject, user_id: subject, ...(authVersion !== undefined && { av: authVersion }) },
        secret,
        { algorithm, expiresIn },
      );
    },

    verify(token: string): TokenPayload {
      return jwt.verify(token, secret, { algorithms: [algorithm] }) as TokenPayload;
    },
  };
}

/**
 * Starts the HTTP server and resolves once it is actively listening.
 *
 */
export function startHttpServer(app: Express, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, () => {
      server.off('error', reject);
      resolve(server);
    }) as Server;
    server.once('error', reject);
  });
}

/**
 * Closes all infrastructure clients and rethrows the first rejection, if any.
 *
 */
async function closeDependencies(database: DatabaseClient, redis?: ManagedRedisClient) {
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
 */
async function checkReadiness(database: DatabaseClient, redis?: ManagedRedisClient) {
  await database.ready();
  await redis?.ready();
}

/**
 * Registers SIGINT and SIGTERM handlers for graceful server and dependency shutdown.
 *
 */
export function registerShutdownHandlers({
  server,
  database,
  redis = undefined,
  processRef = process,
  timeoutMs = SHUTDOWN_TIMEOUT_MS,
}: ShutdownOptions): () => void {
  let shuttingDown = false;

  const finishShutdown = async (serverError?: Error) => {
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

  const shutdown = (signal: string) => {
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
 */
async function buildApp(config: AppConfig, database: DatabaseClient, redis?: ManagedRedisClient) {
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
    await closeDependencies(database, redis).catch(() => {});
    throw error;
  }
}

/**
 * Logs startup failures while hiding detailed error messages in production.
 *
 */
function logStartupError(error: unknown) {
  const err = error as { name?: unknown; code?: unknown } | null;
  logger.error('Startup failed', {
    name: err?.name,
    code: err?.code,
    action: STARTUP_ACTIONS[err?.code as string],
    ...(process.env.NODE_ENV !== 'production' && { message: errorMessage(error) }),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    logStartupError(error);
    process.exitCode = 1;
  });
}
