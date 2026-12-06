export function createUserController(service) {
  return {
    list: async (req, res) => res.json(await service.list({ limit: Number(req.query.limit ?? 100), after: Number(req.query.after ?? 0) })),
    byId: async (req, res) => res.json(await service.byId(req.params.id)),
    byUsername: async (req, res) => res.json(await service.byUsername(req.params.username)),
    current: (req, res) => res.json(req.currentUser),
    register: async (req, res) => { await service.register(req.validatedBody); res.status(201).send('User was created!'); },
    update: async (req, res) => res.json(await service.update(req.params.id, req.validatedBody)),
    remove: async (req, res) => { await service.remove(req.params.id); res.send('User has been deleted'); },
    login: async (req, res) => res.json(await service.login(req.validatedBody)),
  };
}
