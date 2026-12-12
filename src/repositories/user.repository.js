import { isUserRole, registrationRole, USER_PUBLIC_FIELDS } from '../models/user.model.js';

const PUBLIC_COLUMNS = USER_PUBLIC_FIELDS.join(', ');

// All lookup statements are fixed SQL; only values are supplied at runtime.
const FIND_BY_ID = `SELECT ${PUBLIC_COLUMNS} FROM user WHERE id = ? LIMIT 1`;
const FIND_BY_USERNAME = `SELECT ${PUBLIC_COLUMNS} FROM user WHERE username = ? LIMIT 1`;
const FIND_AUTH_USER = `SELECT ${PUBLIC_COLUMNS}, auth_version FROM user WHERE id = ? LIMIT 1`;
const FIND_CREDENTIALS = `SELECT ${PUBLIC_COLUMNS}, password, auth_version FROM user WHERE email = ? LIMIT 1`;

const MUTABLE_COLUMNS = new Set([
  'username',
  'first_name',
  'last_name',
  'email',
  'role',
  'age',
  'password',
]);

export function createUserRepository(query) {
  async function findBy(sql, value) {
    const rows = await query(sql, [value]);

    return rows[0] ?? null;
  }

  return {
    list({ limit, after }) {
      return query(`SELECT ${PUBLIC_COLUMNS} FROM user WHERE id > ? ORDER BY id ASC LIMIT ?`, [
        after,
        limit,
      ]);
    },

    findById(id) {
      return findBy(FIND_BY_ID, id);
    },

    findAuthUser(id) {
      return findBy(FIND_AUTH_USER, id);
    },

    findByUsername(username) {
      return findBy(FIND_BY_USERNAME, username);
    },

    findCredentials(email) {
      return findBy(FIND_CREDENTIALS, email);
    },

    async create({ username, password, first_name, last_name, email, age = 0 }) {
      const result = await query(
        `INSERT INTO user (username, password, first_name, last_name, email, age, role)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [username, password, first_name, last_name, email, age, registrationRole()],
      );

      return result.insertId;
    },

    async update(id, updates) {
      const entries = Object.entries(updates ?? {}).filter(([, value]) => value !== undefined);

      if (entries.length === 0 || entries.some(([key]) => !MUTABLE_COLUMNS.has(key))) {
        throw new TypeError('Invalid or empty update fields');
      }

      if (Object.hasOwn(updates, 'role') && !isUserRole(updates.role)) {
        throw new TypeError('Invalid user role');
      }

      const assignments = entries.map(([key]) => `${key} = ?`);
      if (entries.some(([key]) => key === 'password' || key === 'email')) {
        assignments.push('auth_version = auth_version + 1');
      }
      const values = entries.map(([, value]) => value);

      const result = await query(`UPDATE user SET ${assignments.join(', ')} WHERE id = ?`, [
        ...values,
        id,
      ]);

      return result.affectedRows > 0;
    },

    async delete(id) {
      const result = await query('DELETE FROM user WHERE id = ?', [id]);
      return result.affectedRows > 0;
    },
  };
}
