import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';
import { readFileSync } from 'node:fs';
import { createUserRouter } from './routes/user.route.js';
import { createUserController } from './controllers/user.controller.js';
import { createUserService } from './services/user.service.js';
import { createAuth } from './middleware/auth.middleware.js';
import HttpException from './utils/HttpException.utils.js';
import { createErrorMiddleware } from './middleware/error.middleware.js';

const specification = JSON.parse(readFileSync(new URL('./config/openapi.json', import.meta.url), 'utf8'));
export function createApp({ repository, passwords, tokens, logger = console, corsOrigins = [] }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: corsOrigins }));
  app.use(rateLimit({ windowMs: 15 * 60_000, limit: 100, standardHeaders: 'draft-8', legacyHeaders: false }));
  app.use(express.json({ limit: '32kb' }));
  const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false });
  const controller = createUserController(createUserService({ repository, passwords, tokens }));
  app.get('/health', (req, res) => res.json({ status: 'ok' }));
  app.use('/api/v1/users', createUserRouter({ controller, auth: createAuth({ repository, tokens }), loginLimiter }));
  app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(specification));
  app.use((req, res, next) => next(new HttpException(404, 'Endpoint Not Found')));
  app.use(createErrorMiddleware(logger));
  return app;
}
