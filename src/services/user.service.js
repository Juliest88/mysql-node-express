import HttpException from '../utils/HttpException.utils.js';

function assertFound(user) {
  if (!user) {
    throw new HttpException(404, 'User not found');
  }
  return user;
}

export function createUserService({ repository, passwords, tokens }) {
  return {
    list(options) {
      return repository.list(options);
    },

    async byId(id) {
      return assertFound(await repository.findById(id));
    },

    async byUsername(username) {
      return assertFound(await repository.findByUsername(username));
    },

    async register({ username, first_name, last_name, email, age, password }) {
      const passwordHash = await passwords.hash(password);
      const id = await repository.create({
        username,
        first_name,
        last_name,
        email,
        age,
        password: passwordHash,
      });

      return repository.findById(id);
    },

    async update(id, { confirm_password: _ignored, password, ...fields }) {
      const updates = Object.fromEntries(
        Object.entries(fields).filter(([, value]) => value !== undefined),
      );

      if (password !== undefined) {
        updates.password = await passwords.hash(password);
      }

      if (Object.keys(updates).length === 0) {
        throw new HttpException(400, 'No update fields provided');
      }

      const updated = await repository.update(id, updates);
      if (!updated) {
        throw new HttpException(404, 'User not found');
      }

      return repository.findById(id);
    },

    async remove(id) {
      const deleted = await repository.delete(id);
      if (!deleted) {
        throw new HttpException(404, 'User not found');
      }
    },

    async login({ email, password }) {
      const userWithCredentials = await repository.findCredentials(email);
      const isPasswordValid = await passwords.compare(password, userWithCredentials?.password);

      if (!userWithCredentials || !isPasswordValid) {
        throw new HttpException(401, 'Invalid credentials');
      }

      const { password: _omitted, ...user } = userWithCredentials;
      const token = await tokens.sign(user.id);

      return { ...user, token };
    },
  };
}
