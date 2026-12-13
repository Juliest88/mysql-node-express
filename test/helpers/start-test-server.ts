import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { promisify } from 'node:util';

import { main } from '../../src/server.ts';

type MainOptions = NonNullable<Parameters<typeof main>[0]>;
type MainConfig = NonNullable<MainOptions['config']>;
type MainDatabase = NonNullable<MainOptions['database']>;
type MainRedis = NonNullable<MainOptions['redis']>;
type ShutdownOptions = Parameters<NonNullable<MainOptions['registerShutdown']>>[0];

export interface StartTestServerOptions {
  redis?: MainRedis;
  trustProxy?: MainConfig['trustProxy'];
}

export const createFakeDatabase = (): MainDatabase => ({
  ready: async () => {},
  query: async () => [],
  withTransaction: async () => assert.fail('Unexpected database transaction'),
  close: async () => {},
});

export const createTestConfig = ({
  trustProxy,
}: Pick<MainConfig, 'trustProxy'> = {}): MainConfig => ({
  port: 0,
  db: {},
  bcryptRounds: 4,
  loginAccountKeySecret: 'test-account-key-material'.repeat(2),
  jwt: {
    secret: 'test-only-secret-material'.repeat(2),
    algorithm: 'HS256',
    expiresIn: 3600,
  },
  corsOrigins: [],
  trustProxy,
  enableDocs: false,
  requestLimit: 100,
});

/**
 * Boots the real server against a fake database and closes it when the test ends.
 * A supplied Redis client remains the caller's to close.
 */
export async function startTestServer(
  t: TestContext,
  { redis, trustProxy }: StartTestServerOptions = {},
) {
  const database = createFakeDatabase();
  let registered: ShutdownOptions | undefined;

  const server = await main({
    config: createTestConfig({ trustProxy }),
    database,
    redis,
    // Capture the shutdown arguments instead of attaching process signal handlers.
    registerShutdown: (options: ShutdownOptions) => {
      registered = options;
      return () => {};
    },
  });

  const close = promisify(server.close.bind(server));
  t.after(() => close());

  return { server, database, registered };
}
