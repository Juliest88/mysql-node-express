import type { Server } from 'node:http';

import type { Express } from 'express';

/**
 * Starts the HTTP server and resolves once it is actively listening.
 */
export function startHttpServer(app: Express, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server: Server = app.listen(port, (error?: Error) => {
      if (error) {
        reject(error);
        return;
      }
      server.off('error', reject);
      resolve(server);
    });
    server.once('error', reject);
  });
}
