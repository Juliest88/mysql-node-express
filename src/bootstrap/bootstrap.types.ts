import type { Server } from 'node:http';

import type { JwtOptions } from '../modules/auth/infrastructure/auth.adapters.types.ts';
import type { createDatabase } from '../shared/db/index.ts';
import type { createRedis } from '../shared/infrastructure/redis.ts';

export type DatabaseClient = ReturnType<typeof createDatabase>;

export type ManagedRedisClient = ReturnType<typeof createRedis>;

export interface AppConfig {
  port: number;
  bcryptRounds: number;
  jwt: JwtOptions;
  loginAccountKeySecret: string;
  db: Parameters<typeof createDatabase>[0];
  dbOperationTimeoutMs?: number;
  redisUrl?: string;
  corsOrigins?: readonly string[];
  trustProxy?: boolean | number | string | readonly string[];
  enableDocs?: boolean;
  metricsToken?: string;
  requestLimit?: number;
}

export interface ShutdownOptions {
  server: Server;
  database: DatabaseClient;
  redis?: ManagedRedisClient;
  processRef?: NodeJS.Process;
  timeoutMs?: number;
}
