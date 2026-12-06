import HttpException from '../utils/HttpException.utils.js';

// Precomputed dummy bcrypt hash so unknown-email logins still run a full bcrypt comparison
const DUMMY_PASSWORD_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKcEeO6v7b0n9fM3V0Z7V4k8X6c8Q2Z1W9y2a';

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
      const hashToVerify = userWithCredentials?.password ?? DUMMY_PASSWORD_HASH;
      const isPasswordValid = await passwords.compare(password, hashToVerify);

      if (!userWithCredentials || !isPasswordValid) {
        throw new HttpException(401, 'Invalid credentials');
      }

      const { password: _omitted, ...user } = userWithCredentials;
      const token = await tokens.sign(user.id);

      return { ...user, token };
    },
  };
}
