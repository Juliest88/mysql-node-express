import type { Express } from 'express';

import { createApp } from '../app.ts';
import { composeApplication } from '../composition.ts';
import {
  createPasswordService,
  createTokenService,
} from '../modules/auth/infrastructure/auth.adapters.ts';
import { createRefreshTokenRepository } from '../modules/auth/repositories/refresh-token.repository.ts';
import { RefreshTokenService } from '../modules/auth/services/refresh-token.service.ts';
import { createUserRepository } from '../modules/users/repositories/user.repository.ts';
import type { DependencyMetrics } from '../shared/utils/dependency-metrics.utils.ts';
import logger from '../shared/utils/logger.utils.ts';
import type { AppConfig, DatabaseClient, ManagedRedisClient } from './bootstrap.types.ts';

/**
 * Verifies readiness of required and optional backing services.
 */
export async function checkReadiness(
  database: DatabaseClient,
  redis?: ManagedRedisClient,
): Promise<void> {
  await database.ready();
  await redis?.ready();
}

/**
 * Builds the Express app from configuration and connected infrastructure.
 */
export async function buildApp(
  config: AppConfig,
  database: DatabaseClient,
  redis?: ManagedRedisClient,
  metrics?: DependencyMetrics,
): Promise<Express> {
  const { corsOrigins, trustProxy, enableDocs, metricsToken, requestLimit } = config;

  const tokens = createTokenService(config.jwt);
  const refreshSessions = new RefreshTokenService({
    repository: createRefreshTokenRepository(database),
    tokens,
  });

  const services = composeApplication({
    passwords: await createPasswordService(config.bcryptRounds),
    tokens,
    refreshSessions,
    repository: createUserRepository(database),
    logger,
  });
  return createApp({
    ...services,
    observability: {
      ...services.observability,
      metrics: () => services.observability.metrics() + (metrics?.render() ?? ''),
    },
    loginAccountKeySecret: config.loginAccountKeySecret,
    checkHealth: () => checkReadiness(database, redis),
    logger,
    redis,
    corsOrigins,
    trustProxy,
    enableDocs,
    metricsToken,
    requestLimit,
  });
}
