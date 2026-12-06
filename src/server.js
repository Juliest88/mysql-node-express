import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomBytes } from 'node:crypto';
import { loadConfig } from './config/index.js';
import { createDatabase } from './db/index.js';
import { createUserRepository } from './repositories/user.repository.js';
import { createApp } from './app.js';
import logger from './utils/logger.utils.js';

async function main() {
  const config = loadConfig();
  const database = createDatabase(config.db);
  try {
    await database.ready();
    const dummyHash = await bcrypt.hash(randomBytes(32).toString('hex'), config.bcryptRounds);
    const passwords = {
      hash: password => bcrypt.hash(password, config.bcryptRounds),
      compare: (password, hash) => bcrypt.compare(password, hash ?? dummyHash),
    };
    const { secret, algorithm, expiresIn } = config.jwt;
    const tokens = {
      sign: id => jwt.sign({ user_id: String(id) }, secret, { algorithm, expiresIn }),
      verify: token => jwt.verify(token, secret, { algorithms: [algorithm] }),
    };
    const app = createApp({ repository: createUserRepository(database.query), passwords, tokens, logger, corsOrigins: config.corsOrigins });
    const server = await new Promise((resolve, reject) => {
      const instance = app.listen(config.port, () => resolve(instance));
      instance.once('error', reject);
    });
    logger.info(`Server running on port ${config.port}`);
    let closing = false;
    const shutdown = () => {
      if (closing) return;
      closing = true;
      const timeout = setTimeout(() => process.exit(1), 10_000).unref();
      server.close(async error => {
        try { await database.close(); process.exitCode = error ? 1 : 0; }
        catch { process.exitCode = 1; }
        finally { clearTimeout(timeout); }
      });
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  } catch (error) { await database.close(); throw error; }
}
main().catch(error => { logger.error('Startup failed', { name: error.name, code: error.code, message: error.message }); process.exitCode = 1; });
