import app from "./app.js";
import config from "./config/index.js";
import { connectDb, closeDb } from "./db/index.js";
import logger from "./utils/logger.utils.js";

try {
  await connectDb();
  logger.info("Database connected");
} catch (error) {
  logger.error("Database startup failed: " + (error.code ?? error.name));
  await closeDb();
  process.exit(1);
}

const server = app.listen(config.port, () => {
  logger.info("Server running on port " + config.port);
});

function shutdown() {
  server.close(async (error) => {
    try {
      await closeDb();
      process.exitCode = error ? 1 : 0;
    } catch {
      process.exitCode = 1;
    }
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
