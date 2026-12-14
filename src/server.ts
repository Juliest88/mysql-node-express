import type { Server } from 'node:http';
import { pathToFileURL } from 'node:url';

import type {
  AppConfig,
  DatabaseClient,
  ManagedRedisClient,
  ShutdownOptions,
} from './bootstrap/bootstrap.types.ts';
import { buildApp, checkReadiness } from './bootstrap/build-app.ts';
import { startHttpServer } from './bootstrap/http-server.ts';
import { closeDependencies, registerShutdownHandlers } from './bootstrap/shutdown.ts';
import { ConfigError, loadConfig, readNodeEnv } from './config/index.ts';
import { createDatabase, DB_SCHEMA_NOT_READY } from './shared/db/index.ts';
import { createRedis } from './shared/infrastructure/redis.ts';
import { createDependencyMetrics } from './shared/utils/dependency-metrics.utils.ts';
import { safeErrorDiagnostics } from './shared/utils/error-diagnostics.utils.ts';
import logger from './shared/utils/logger.utils.ts';

export { registerShutdownHandlers, startHttpServer };

interface MainOptions {
  config?: AppConfig;
  metrics?: ReturnType<typeof createDependencyMetrics>;
  database?: DatabaseClient;
  registerShutdown?: (options: ShutdownOptions) => () => void;
  redis?: ManagedRedisClient;
  redisFactory?: typeof createRedis;
}

const STARTUP_ACTIONS: Partial<Record<string, string>> = {
  [DB_SCHEMA_NOT_READY]: 'Run make migrate before deploying',
};

/**
 * Bootstraps infrastructure dependencies, creates the Express app, and starts listening.
 */
export async function main({
  config = loadConfig(),
  metrics = createDependencyMetrics(),
  database = createDatabase(config.db, { timeoutMs: config.dbOperationTimeoutMs, metrics }),
  registerShutdown = registerShutdownHandlers,
  redis = undefined,
  redisFactory = createRedis,
}: MainOptions = {}): Promise<Server> {
  let server: Server | undefined;
  try {
    redis ??= config.redisUrl ? redisFactory({ url: config.redisUrl, logger, metrics }) : undefined;
    await redis?.connect();
    await checkReadiness(database, redis);

    const app = await buildApp(config, database, redis, metrics);
    server = await startHttpServer(app, config.port);
    logger.info(`Server running on port ${config.port}`);

    registerShutdown({ server, database, redis });
    return server;
  } catch (error) {
    server?.close();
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
