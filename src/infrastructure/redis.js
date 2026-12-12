import { createClient } from 'redis';

const INITIAL_RECONNECT_LIMIT = 5;
const BASE_RECONNECT_DELAY_MS = 100;
const MAX_RECONNECT_DELAY_MS = 5_000;
const CONNECT_TIMEOUT_MS = 5_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 1_000;

/**
 * @typedef {object} RedisLogger
 * @property {(message: string, meta?: Record<string, unknown>) => void} error
 */

/**
 * @typedef {object} RedisCommandClient
 * @property {() => Promise<string>} ping
 * @property {(args: string[]) => Promise<unknown>} sendCommand
 */

/**
 * @typedef {object} RedisClient
 * @property {boolean} isOpen
 * @property {() => Promise<unknown>} connect
 * @property {() => void | Promise<void>} destroy
 * @property {(event: 'error', listener: (error: Error) => void) => unknown} on
 * @property {(options: { timeout: number, rejectInFlight: boolean }) => RedisCommandClient} withCommandOptions
 */

/**
 * @typedef {(options: {
 *   url: string,
 *   disableOfflineQueue: boolean,
 *   socket: {
 *     connectTimeout: number,
 *     reconnectStrategy: (retries: number) => number | false,
 *   },
 * }) => RedisClient} RedisClientFactory
 */

/**
 * @typedef {object} RedisAdapter
 * @property {() => Promise<void>} connect
 * @property {() => Promise<string>} ready
 * @property {(args: string[]) => Promise<unknown>} sendCommand
 * @property {() => Promise<void>} close
 */

/**
 * @typedef {object} CreateRedisOptions
 * @property {string} url
 * @property {RedisLogger} logger
 * @property {RedisClientFactory} [clientFactory]
 * @property {number} [commandTimeoutMs]
 */

/**
 * Exponential backoff, capped at the maximum delay.
 *
 * @param {number} retries
 * @returns {number}
 */
const reconnectDelay = (retries) =>
  Math.min(BASE_RECONNECT_DELAY_MS * 2 ** retries, MAX_RECONNECT_DELAY_MS);

/**
 * Creates a resilient Redis adapter with bounded startup retries and per-command timeouts.
 *
 * @param {CreateRedisOptions} options
 * @returns {RedisAdapter}
 */
export function createRedis({
  url,
  logger,
  clientFactory = /** @type {RedisClientFactory} */ (/** @type {unknown} */ (createClient)),
  commandTimeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
}) {
  let connectedOnce = false;

  // Fail startup if Redis is unavailable; once online, keep trying to recover.
  /** @param {number} retries */
  const reconnectStrategy = (retries) => {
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
    async connect() {
      await client.connect();
      connectedOnce = true;
    },
    ready: () => commands.ping(),
    sendCommand: (args) => commands.sendCommand(args),
    async close() {
      if (client.isOpen) {
        await client.destroy();
      }
    },
  };
}
