import { randomUUID } from 'node:crypto';

import { type RedisReply, RedisStore } from 'rate-limit-redis';
import { createClient } from 'redis';

import { RATE_LIMIT_PREFIX, RATE_LIMIT_SCOPES } from '../constants/rate-limit.constants.ts';
import type { CreateRedisOptions, RedisAdapter } from './redis.types.ts';

const PROBE_WINDOW_MS = 5_000;

function validateProbeReply(reply: unknown): void {
  // The store parses integers permissively. Check raw Lua results before conversion.
  if (
    !Array.isArray(reply) ||
    reply.length !== 2 ||
    !Number.isSafeInteger(reply[0]) ||
    !Number.isSafeInteger(reply[1]) ||
    reply[1] <= 0 ||
    reply[1] > PROBE_WINDOW_MS
  ) {
    throw new Error('Invalid Redis readiness reply');
  }
}

const INITIAL_RECONNECT_LIMIT = 5;
const BASE_RECONNECT_DELAY_MS = 100;
const MAX_RECONNECT_DELAY_MS = 5_000;
const CONNECT_TIMEOUT_MS = 5_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 1_000;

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
  clientFactory = createClient,
  commandTimeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
  metrics,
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

  const sendCommand = (args: string[]): Promise<unknown> =>
    metrics
      ? metrics.observe('redis_command', () => commands.sendCommand(args))
      : commands.sendCommand(args);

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
        async sendCommand(...args): Promise<RedisReply> {
          const reply = await sendCommand(args);
          if (args[0] === 'EVALSHA') validateProbeReply(reply);
          return reply as RedisReply;
        },
      });
      await store.init({ windowMs: PROBE_WINDOW_MS } as Parameters<RedisStore['init']>[0]);
      const probeId = randomUUID();
      const results = await Promise.allSettled(
        RATE_LIMIT_SCOPES.map(async (scope) => {
          const key = `${scope}:readiness:${probeId}`;
          // Exercise SET/PTTL on the first hit and INCR/PTTL on the second.
          for (const expected of [1, 2]) {
            const { totalHits } = await store.increment(key);
            if (totalHits !== expected) throw new Error('Invalid Redis readiness counter');
          }
        }),
      );
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
      }
      return pong;
    },
    sendCommand,
    async close(): Promise<void> {
      if (client.isOpen) {
        await client.destroy();
      }
    },
  };
}
