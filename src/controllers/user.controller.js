import { matchedData } from 'express-validator';

import { PAGINATION } from '../config/pagination.js';
import { toPublicUser } from '../dtos/user.dto.js';

export function createUserController(service) {
  return {
    async list(req, res) {
      const { limit = PAGINATION.defaultLimit, after = PAGINATION.minAfter } = matchedData(req, {
        locations: ['query'],
      });
      const users = await service.list({ limit, after });
      res.json(users);
    },

    async byId(req, res) {
      const user = await service.byId(req.params.id);
      res.json(user);
    },

    async byUsername(req, res) {
      const user = await service.byUsername(req.params.username);
      res.json(user);
    },

    current(req, res) {
      res.json(toPublicUser(req.currentUser));
    },

    async register(req, res) {
      const user = await service.register(req.validatedBody);
      res.status(201).json(user ?? { message: 'User created' });
    },

    async update(req, res) {
      const user = await service.update(req.params.id, req.validatedBody);
      res.json(user);
    },

    async remove(req, res) {
      await service.remove(req.params.id);
      res.status(204).end();
    },

    async login(req, res) {
      const session = await service.login(req.validatedBody);
      res.json(session);
    },
  };
}
