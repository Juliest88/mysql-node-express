import { randomUUID } from 'node:crypto';

import { type RedisReply, RedisStore } from 'rate-limit-redis';
import { createClient } from 'redis';

import { RATE_LIMIT_PREFIX, RATE_LIMIT_SCOPES } from '../constants/rate-limit.ts';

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
    async ready(): Promise<string> {
      const pong = await commands.ping();
      // Probe the actual limiter scripts, not just connectivity. Unique keys expire
      // automatically and cannot collide with IP, account digest or numeric user keys.
      const store = new RedisStore({
        prefix: RATE_LIMIT_PREFIX,
        sendCommand: (...args): Promise<RedisReply> =>
          commands.sendCommand(args) as Promise<RedisReply>,
      });
      await store.init({ windowMs: 5_000 } as Parameters<RedisStore['init']>[0]);
      const probeId = randomUUID();
      const results = await Promise.allSettled(
        RATE_LIMIT_SCOPES.map(async (scope) => {
          const key = `${scope}:readiness:${probeId}`;
          // Exercise SET/PTTL on the first hit and INCR/PTTL on the second.
          await store.increment(key);
          await store.increment(key);
        }),
      );
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
      }
      return pong;
    },
    sendCommand: (args: string[]): Promise<unknown> => commands.sendCommand(args),
    async close(): Promise<void> {
      if (client.isOpen) {
        await client.destroy();
      }
    },
  };
}
