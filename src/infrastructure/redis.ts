import { createClient } from 'redis';

const INITIAL_RECONNECT_LIMIT = 5;
const BASE_RECONNECT_DELAY_MS = 100;
const MAX_RECONNECT_DELAY_MS = 5_000;
const CONNECT_TIMEOUT_MS = 5_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 1_000;

interface RedisLogger {
  error: (message: string, meta?: Record<string, unknown>) => void;
}

interface RedisCommandClient {
  ping: () => Promise<string>;
  sendCommand: (args: string[]) => Promise<unknown>;
}

interface RedisClient {
  isOpen: boolean;
  connect: () => Promise<unknown>;
  destroy: () => void | Promise<void>;
  on: (event: 'error', listener: (error: Error) => void) => unknown;
  withCommandOptions: (options: { timeout: number; rejectInFlight: boolean }) => RedisCommandClient;
}

type RedisClientFactory = (options: {
  url: string;
  disableOfflineQueue: boolean;
  socket: {
    connectTimeout: number;
    reconnectStrategy: (retries: number) => number | false;
  };
}) => RedisClient;

interface RedisAdapter {
  connect: () => Promise<void>;
  ready: () => Promise<string>;
  sendCommand: (args: string[]) => Promise<unknown>;
  close: () => Promise<void>;
}

interface CreateRedisOptions {
  url: string;
  logger: RedisLogger;
  clientFactory?: RedisClientFactory;
  commandTimeoutMs?: number;
}

/**
 * Exponential backoff, capped at the maximum delay.
 */
const reconnectDelay = (retries: number): number =>
  Math.min(BASE_RECONNECT_DELAY_MS * 2 ** retries, MAX_RECONNECT_DELAY_MS);

/**
 * Creates a resilient Redis adapter with bounded startup retries and per-command timeouts.
 */
export function createRedis({
  url,
  logger,
  clientFactory = createClient as unknown as RedisClientFactory,
  commandTimeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
}: CreateRedisOptions): RedisAdapter {
  let connectedOnce = false;

  // Fail startup if Redis is unavailable; once online, keep trying to recover.
  const reconnectStrategy = (retries: number): number | false => {
    const giveUp = !connectedOnce && retries >= INITIAL_RECONNECT_LIMIT;
    return giveUp ? false : reconnectDelay(retries);
  };

  const client = clientFactory({
    url,
    disableOfflineQueue: true,
    socket: { connectTimeout: CONNECT_TIMEOUT_MS, reconnectStrategy },
  });

  client.on('error', (error) => {
    logger.error('Redis connection error', { name: error.name });
  });

  const commands = client.withCommandOptions({
    timeout: commandTimeoutMs,
    rejectInFlight: true,
  });

  return {
    async connect(): Promise<void> {
      await client.connect();
      connectedOnce = true;
    },
    ready: (): Promise<string> => commands.ping(),
    sendCommand: (args: string[]): Promise<unknown> => commands.sendCommand(args),
    async close(): Promise<void> {
      if (client.isOpen) {
        await client.destroy();
      }
    },
  };
}
