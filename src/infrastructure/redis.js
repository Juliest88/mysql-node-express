import { createClient } from 'redis';

const INITIAL_RECONNECT_LIMIT = 5;

export function createRedis({
  url,
  logger,
  clientFactory = createClient,
  commandTimeoutMs = 1_000,
}) {
  let connectedOnce = false;
  const client = clientFactory({
    url,
    disableOfflineQueue: true,
    socket: {
      connectTimeout: 5_000,
      reconnectStrategy(retries) {
        // Fail startup if Redis is unavailable; once online, keep trying to recover.
        if (!connectedOnce && retries >= INITIAL_RECONNECT_LIMIT) return false;
        return Math.min(100 * 2 ** retries, 5_000);
      },
    },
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
        client.destroy();
      }
    },
  };
}
