import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { startHttpServer, main } from '../src/server.js';

test('HTTP server starts on an ephemeral port and serves requests', async () => {
  const server = await startHttpServer(
    {
      listen: (port, callback) => createServer((_req, res) => res.end('ok')).listen(port, callback),
    },
    0,
  );
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}`);
    assert.equal(await response.text(), 'ok');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('startup failure closes database', async () => {
  let closed = false;
  await assert.rejects(
    main({
      config: {},
      database: {
        ready: async () => {
          throw new Error('offline');
        },
        close: async () => {
          closed = true;
        },
      },
    }),
    /offline/,
  );
  assert.equal(closed, true);
});
