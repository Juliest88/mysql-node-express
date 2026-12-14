import type { DependencyMetrics } from '../utils/dependency-metrics.utils.ts';

export interface RedisLogger {
  error: (message: string, meta?: Record<string, unknown>) => void;
}

export interface RedisCommandClient {
  ping: () => Promise<string>;
  sendCommand: (args: string[]) => Promise<unknown>;
}

export interface RedisClient {
  isOpen: boolean;
  connect: () => Promise<unknown>;
  destroy: () => void | Promise<void>;
  on: (event: 'error', listener: (error: Error) => void) => unknown;
  withCommandOptions: (options: { timeout: number; rejectInFlight: boolean }) => RedisCommandClient;
}

export type RedisClientFactory = (options: {
  url: string;
  disableOfflineQueue: boolean;
  socket: {
    connectTimeout: number;
    reconnectStrategy: (retries: number) => number | false;
  };
}) => RedisClient;

export interface RedisAdapter {
  connect: () => Promise<void>;
  ready: () => Promise<string>;
  sendCommand: (args: string[]) => Promise<unknown>;
  close: () => Promise<void>;
}

export interface CreateRedisOptions {
  url: string;
  logger: RedisLogger;
  clientFactory?: RedisClientFactory;
  commandTimeoutMs?: number;
  metrics?: DependencyMetrics;
}
