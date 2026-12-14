import type { NextFunction, Request, Response } from 'express';

import type { AuthMetrics as AuthMetricSink } from '../../ports/auth-metrics.ports.ts';

export interface AuthEvents {
  registrations: number;
  loginSuccesses: number;
  loginFailures: number;
}

export interface AuthMetrics extends AuthMetricSink {
  snapshot: () => AuthEvents;
}

export type ObservableRequest = Request & { requestId?: string };

export type ObservabilityMiddleware = (
  req: ObservableRequest,
  res: Response,
  next: NextFunction,
) => void;

export interface Observability {
  middleware: ObservabilityMiddleware;
  metrics: () => string;
  authMetrics: AuthMetrics;
}

export interface Logger {
  info?: (message: string, meta?: Record<string, unknown>) => void;
}

export interface HistogramEntry {
  count: number;
  sum: number;
  buckets: Array<{ limit: number; count: number }>;
}

export interface RequestMetrics {
  start: () => void;
  active: () => number;
  record: (labels: string, duration: number) => void;
  entries: () => IterableIterator<[string, HistogramEntry]>;
}
