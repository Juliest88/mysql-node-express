import { main } from '../../src/server.js';

export async function startTestServer(t, { redis, trustProxy } = {}) {
  const database = { ready: async () => {}, query: async () => [], close: async () => {} };
  let registered;
  const server = await main({
    config: {
      port: 0,
      bcryptRounds: 4,
      jwt: { secret: 'test-only-secret-material'.repeat(2), algorithm: 'HS256', expiresIn: '1h' },
      corsOrigins: [],
      trustProxy,
      enableDocs: false,
      requestLimit: 100,
    },
    database,
    redis,
    registerShutdown: (args) => {
      registered = args;
    },
  });
  t.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  return { server, database, registered };
}
