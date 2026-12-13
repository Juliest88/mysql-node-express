import { safeErrorDiagnostics } from '../shared/utils/error-diagnostics.utils.ts';
import logger from '../shared/utils/logger.utils.ts';
import type { DatabaseClient, ManagedRedisClient, ShutdownOptions } from './bootstrap.types.ts';

const SHUTDOWN_TIMEOUT_MS = 10_000;
const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM'] as const;

type ShutdownSignal = (typeof SHUTDOWN_SIGNALS)[number];

/**
 * Closes all infrastructure clients and rethrows the first rejection, if any.
 */
export async function closeDependencies(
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
