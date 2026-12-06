const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const DEFAULT_OFFSET = 0;

function parsePositiveInt(raw, fallback, max = Number.POSITIVE_INFINITY) {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(parsed, max);
}

export function createUserController(service) {
  return {
    async list(req, res) {
      const users = await service.list({
        limit: parsePositiveInt(req.query.limit, DEFAULT_LIMIT, MAX_LIMIT),
        after: parsePositiveInt(req.query.after, DEFAULT_OFFSET),
      });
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
      res.json(req.currentUser);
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
