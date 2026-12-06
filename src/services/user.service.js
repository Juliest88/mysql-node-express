import HttpException from '../utils/HttpException.utils.js';

export function createUserService({ repository, passwords, tokens }) {
  function required(user) {
    if (!user) throw new HttpException(404, 'User not found');
    return user;
  }
  return {
    list: options => repository.list(options),
    async byId(id) { return required(await repository.findById(id)); },
    async byUsername(username) { return required(await repository.findByUsername(username)); },
    async register({ username, first_name, last_name, email, age, password }) {
      await repository.create({ username, first_name, last_name, email, age, password: await passwords.hash(password) });
    },
    async update(id, { confirm_password, password, ...fields }) {
      if (password !== undefined) fields.password = await passwords.hash(password);
      if (!Object.keys(fields).length) throw new HttpException(400, 'No update fields');
      const result = await repository.update(id, fields);
      if (!result.affectedRows) throw new HttpException(404, 'User not found');
      return { message: 'User updated successfully' };
    },
    async remove(id) {
      if (!(await repository.delete(id)).affectedRows) throw new HttpException(404, 'User not found');
    },
    async login({ email, password }) {
      const user = await repository.findCredentials(email);
      const matches = await passwords.compare(password, user?.password);
      if (!user || !matches) throw new HttpException(401, 'Invalid credentials');
      const { password: omitted, ...publicUser } = user;
      return { ...publicUser, token: tokens.sign(user.id) };
    },
  };
}
