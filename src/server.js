import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

import { createApp } from './app.js';
import { loadConfig } from './config/index.js';
import { createDatabase } from './db/index.js';
import { createRedis } from './infrastructure/redis.js';
import { createUserRepository } from './repositories/user.repository.js';
import logger from './utils/logger.utils.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

export async function createPasswordService(rounds) {
  const dummyHash = await bcrypt.hash(randomBytes(32).toString('hex'), rounds);

  return {
    hash: (password) => bcrypt.hash(password, rounds),
    compare: (password, hash) => bcrypt.compare(password, hash ?? dummyHash),
  };
}

export function createTokenService({ secret, algorithm, expiresIn }) {
  return {
    /** @param {number} id @param {number} authVersion */
    sign: (id, authVersion) =>
      jwt.sign({ sub: String(id), user_id: String(id), av: authVersion }, secret, {
        algorithm,
        expiresIn,
      }),
    verify: (token) =>
      jwt.verify(token, secret, {
        algorithms: [algorithm],
      }),
  };
}

export function startHttpServer(app, port) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, () => {
      server.off('error', reject);
      resolve(server);
    });
    server.once('error', reject);
  });
}

async function closeDependencies(database, redis) {
  const results = await Promise.allSettled([
    Promise.resolve().then(() => database.close()),
    Promise.resolve().then(() => redis?.close()),
  ]);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
}

async function checkReadiness(database, redis) {
  await database.ready();
  await redis?.ready();
}

export function registerShutdownHandlers({
  server,
  database,
  redis = undefined,
  processRef = process,
  timeoutMs = SHUTDOWN_TIMEOUT_MS,
}) {
  let shuttingDown = false;

  const shutdown = (signal) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    logger.info(`Received ${signal}, shutting down gracefully...`);

    const forceExitTimer = setTimeout(() => {
      logger.error('Graceful shutdown timed out, forcing exit');
      processRef.exit(1);
    }, timeoutMs).unref();

    server.closeIdleConnections?.();

    server.close(async (serverError) => {
      try {
        if (serverError) {
          logger.error('Error closing HTTP server', { message: serverError.message });
          processRef.exitCode = 1;
        }
        await closeDependencies(database, redis);
        logger.info('Shutdown complete');
      } catch (dbError) {
        logger.error('Error closing dependencies', { message: dbError.message });
        processRef.exitCode = 1;
      } finally {
        clearTimeout(forceExitTimer);
      }
    });
  };

  const onInterrupt = () => shutdown('SIGINT');
  const onTerminate = () => shutdown('SIGTERM');
  processRef.on('SIGINT', onInterrupt);
  processRef.on('SIGTERM', onTerminate);

  return () => {
    processRef.off('SIGINT', onInterrupt);
    processRef.off('SIGTERM', onTerminate);
  };
}

export async function main({
  config = loadConfig(),
  database = createDatabase(config.db),
  registerShutdown = registerShutdownHandlers,
  redis = undefined,
  redisFactory = createRedis,
} = {}) {
  try {
    redis ??= config.redisUrl ? redisFactory({ url: config.redisUrl, logger }) : undefined;
    await redis?.connect();
    await checkReadiness(database, redis);

    const passwords = await createPasswordService(config.bcryptRounds);
    const tokens = createTokenService(config.jwt);
    const repository = createUserRepository(database.query);

    const app = createApp({
      repository,
      passwords,
      tokens,
      logger,
      corsOrigins: config.corsOrigins,
      trustProxy: config.trustProxy,
      checkHealth: () => checkReadiness(database, redis),
      redis,
      enableDocs: config.enableDocs,
      metricsToken: config.metricsToken,
      requestLimit: config.requestLimit,
    });

    const server = await startHttpServer(app, config.port);
    logger.info(`Server running on port ${config.port}`);

    registerShutdown({ server, database, redis });
    return server;
  } catch (error) {
    await closeDependencies(database, redis).catch(() => {});
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    logger.error('Startup failed', {
      name: error?.name,
      code: error?.code,
      ...(process.env.NODE_ENV !== 'production' && { message: error?.message }),
    });
    process.exitCode = 1;
  });
}
