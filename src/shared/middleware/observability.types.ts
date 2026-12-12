import type { NextFunction, Request, Response } from 'express';

import type { AuthMetrics as AuthMetricSink } from '../../modules/users/services/user.ports.ts';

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
