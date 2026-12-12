import { matchedData } from 'express-validator';

import { PAGINATION } from '../config/pagination.js';
import { toPublicUser } from '../dtos/user.dto.js';

/**
 * @typedef {import('express').Request<{ id: string, username: string }> & {
 *   currentUser?: any,
 *   validatedBody?: any,
 * }} UserRequest
 */

/**
 * @typedef {object} UserService
 * @property {(params: { limit: number, after: number }) => Promise<unknown>} list
 * @property {(id: string) => Promise<unknown>} byId
 * @property {(username: string) => Promise<unknown>} byUsername
 * @property {(payload: unknown) => Promise<unknown>} register
 * @property {(id: string, payload: unknown) => Promise<unknown>} update
 * @property {(id: string) => Promise<void>} remove
 * @property {(payload: unknown) => Promise<unknown>} login
 */

/**
 * Creates HTTP handlers for user endpoints.
 *
 * @param {UserService} service
 */
export function createUserController(service) {
  return {
    /**
     * @param {UserRequest} req
     * @param {import('express').Response} res
     * @returns {Promise<void>}
     */
    async list(req, res) {
      const { limit = PAGINATION.defaultLimit, after = PAGINATION.minAfter } = matchedData(req, {
        locations: ['query'],
      });
      const users = await service.list({ limit, after });
      res.json(users);
    },

    /**
     * @param {UserRequest} req
     * @param {import('express').Response} res
     * @returns {Promise<void>}
     */
    async byId(req, res) {
      const user = await service.byId(req.params.id);
      res.json(user);
    },

    /**
     * @param {UserRequest} req
     * @param {import('express').Response} res
     * @returns {Promise<void>}
     */
    async byUsername(req, res) {
      const user = await service.byUsername(req.params.username);
      res.json(user);
    },

    /**
     * @param {UserRequest} req
     * @param {import('express').Response} res
     * @returns {void}
     */
    current(req, res) {
      res.json(toPublicUser(req.currentUser));
    },

    /**
     * @param {UserRequest} req
     * @param {import('express').Response} res
     * @returns {Promise<void>}
     */
    async register(req, res) {
      const user = await service.register(req.validatedBody);
      res.status(201).json(user);
    },

    /**
     * @param {UserRequest} req
     * @param {import('express').Response} res
     * @returns {Promise<void>}
     */
    async update(req, res) {
      const user = await service.update(req.params.id, req.validatedBody);
      res.json(user);
    },

    /**
     * @param {UserRequest} req
     * @param {import('express').Response} res
     * @returns {Promise<void>}
     */
    async remove(req, res) {
      await service.remove(req.params.id);
      res.status(204).end();
    },

    /**
     * @param {UserRequest} req
     * @param {import('express').Response} res
     * @returns {Promise<void>}
     */
    async login(req, res) {
      const session = await service.login(req.validatedBody);
      res.json(session);
    },
  };
}
