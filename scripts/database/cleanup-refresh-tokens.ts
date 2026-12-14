import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { ConfigError, loadDatabaseConfig } from '../../src/config/index.ts';
import { createDatabase } from '../../src/shared/db/index.ts';
import { readCount } from '../../src/shared/utils/database-results.ts';

type CleanupDatabase = Pick<ReturnType<typeof createDatabase>, 'query' | 'close'>;

const DEFAULT_BATCH_SIZE = 1_000;
const DEFAULT_MAX_BATCHES = 20;
const MAX_BATCH_SIZE = 1_000;
const MAX_BATCHES = 100;

import { sql } from '../../src/shared/db/sql.ts';

function boundedInteger(raw: string, max: number, option: string): number {
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new ConfigError(`--${option} must be an integer between 1 and ${max}`);
  }
  return value;
}

function cleanupOptions(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      'batch-size': { type: 'string', default: String(DEFAULT_BATCH_SIZE) },
      'max-batches': { type: 'string', default: String(DEFAULT_MAX_BATCHES) },
    },
  });
  return {
    batchSize: boundedInteger(values['batch-size'], MAX_BATCH_SIZE, 'batch-size'),
    maxBatches: boundedInteger(values['max-batches'], MAX_BATCHES, 'max-batches'),
  };
}

function openCleanupDatabase(): CleanupDatabase {
  const { db, dbOperationTimeoutMs } = loadDatabaseConfig();
  return createDatabase({ ...db, connectionLimit: 1 }, { timeoutMs: dbOperationTimeoutMs });
}

export async function runRefreshTokenCleanup(
  args: string[],
  openDatabase: () => CleanupDatabase = openCleanupDatabase,
) {
  const { batchSize, maxBatches } = cleanupOptions(args);
  const database = openDatabase();
  // mysql2 encodes JS numbers as DOUBLE; MySQL LIMIT accepts a decimal string instead.
  const statement = sql`
  DELETE FROM refresh_tokens
  WHERE expires_at <= UTC_TIMESTAMP(6)
  ORDER BY expires_at, token_hash
  LIMIT ${String(batchSize)}
`;
  let deleted = 0;
  let batches = 0;
  try {
    while (batches < maxBatches) {
      // Commit each statement independently to release locks before the next batch.
      const affectedRows = readCount(await database.query(statement), 'affectedRows');
      if (affectedRows > batchSize) throw new TypeError('Delete count exceeds batch size');
      batches += 1;
      deleted += affectedRows;
      if (affectedRows < batchSize) return { deleted, batches, limitReached: false };
    }
    return { deleted, batches, limitReached: true };
  } finally {
    await database.close();
  }
}

function safeError(error: unknown): string {
  if (error instanceof ConfigError) return error.message;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code)
    ? `Operation failed (${code})`
    : 'Operation failed';
}

export async function runCleanupCli(
  args: string[],
  openDatabase = openCleanupDatabase,
  output: { log(line: string): void; error(line: string): void } = console,
) {
  try {
    const report = await runRefreshTokenCleanup(args, openDatabase);
    output.log(JSON.stringify({ job: 'refresh-token-cleanup', ...report }));
    return 0;
  } catch (error) {
    output.error(`Refresh token cleanup failed: ${safeError(error)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCleanupCli(process.argv.slice(2));
}
