import { promisify } from 'node:util';

import { main } from '../../src/server.ts';

const createFakeDatabase = () => ({
  ready: async () => {},
  query: async () => [],
  close: async () => {},
});

const createTestConfig = ({ trustProxy }) => ({
  port: 0, // Any free port.
  bcryptRounds: 4, // Cheap hashing keeps tests fast.
  jwt: { secret: 'test-only-secret-material'.repeat(2), algorithm: 'HS256', expiresIn: '1h' },
  corsOrigins: [],
  trustProxy,
  enableDocs: false,
  requestLimit: 100,
});

/**
 * Boots the real server against a fake database and closes it when the test ends.
 * A supplied Redis client remains the caller's to close.
 */
export async function startTestServer(t, { redis, trustProxy } = {}) {
  const database = createFakeDatabase();
  let registered;

  const server = await main({
    config: createTestConfig({ trustProxy }),
    database,
    redis,
    // Capture the shutdown arguments instead of attaching process signal handlers.
    registerShutdown: (options) => {
      registered = options;
    },
  });

  const close = promisify(server.close.bind(server));
  t.after(() => close());

  return { server, database, registered };
}
