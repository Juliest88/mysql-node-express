import type { Request } from 'express';

export type ValidatedRequest = Request & { validatedBody?: Record<string, unknown> };
