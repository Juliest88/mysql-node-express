import { createClient } from 'redis';

export function createRedis({ url, logger, clientFactory = createClient }) {
  const client = clientFactory({
    url,
    disableOfflineQueue: true,
    socket: {
      connectTimeout: 5_000,
      reconnectStrategy: (retries) => (retries >= 5 ? false : Math.min(retries * 100, 1_000)),
    },
  });

  client.on('error', (error) => {
    logger.error('Redis connection error', { name: error.name });
  });

  return {
    connect: () => client.connect(),
    ready: () => client.ping(),
    sendCommand: (args) => client.sendCommand(args),
    async close() {
      if (client.isOpen) {
        client.destroy();
      }
    },
  };
}
