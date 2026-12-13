import { DEFAULT_REQUEST_LIMIT } from '../shared/constants/rate-limit.constants.ts';
import type { JwtAlgorithm, NodeEnv } from './config.types.ts';

export const JWT_SECRET_BYTES = {
  HS256: 32,
  HS384: 48,
  HS512: 64,
} as const;

export const JWT_ALGORITHMS: ReadonlySet<JwtAlgorithm> = new Set(
  Object.keys(JWT_SECRET_BYTES) as JwtAlgorithm[],
);

export const ENVIRONMENTS: ReadonlySet<NodeEnv> = new Set(['development', 'test', 'production']);
export const REDIS_RATE_LIMIT_MODES = new Set(['redis', 'memory'] as const);
export const MAX_PRODUCTION_JWT_TTL_SECONDS = 3600;
export const MIN_LOGIN_ACCOUNT_KEY_SECRET_BYTES = 32;
export const JWT_LEGACY_MAX_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000;

export const DEFAULT_JWT_ISSUER = 'mysql-node-express';
export const DEFAULT_JWT_AUDIENCE = 'mysql-node-express-api';

export const DURATION_SECONDS = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
} as const;

export const METRICS_TOKEN_PATTERN = /^[A-Za-z0-9._~-]{32,}$/;

export const DEFAULT_DB_OPERATION_TIMEOUT_MS = 5_000;

export const DEFAULTS = {
  port: 3331,
  environment: 'development' as NodeEnv,
  dbPort: 3306,
  dbConnectionLimit: 10,
  dbQueueLimit: 100,
  dbConnectTimeoutMs: 10_000,
  jwtAlgorithm: 'HS256' as JwtAlgorithm,
  jwtExpiresIn: '15m',
  requestLimit: DEFAULT_REQUEST_LIMIT,
  bcryptRounds: 12,
} as const;
