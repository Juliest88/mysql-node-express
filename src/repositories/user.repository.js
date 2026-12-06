import { USER_PUBLIC_FIELDS, isUserRole, registrationRole } from '../models/user.model.js';

const PUBLIC_COLUMNS = USER_PUBLIC_FIELDS.join(', ');

const LOOKUP_COLUMNS = new Set(['id', 'username', 'email']);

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
  async function findBy(column, value, { includeCredentials = false } = {}) {
    if (!LOOKUP_COLUMNS.has(column)) {
      throw new TypeError(`Invalid lookup column: ${column}`);
    }

    const columns = includeCredentials ? `${PUBLIC_COLUMNS}, password` : PUBLIC_COLUMNS;
    const rows = await query(`SELECT ${columns} FROM user WHERE ${column} = ? LIMIT 1`, [value]);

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
      return findBy('id', id);
    },

    findByUsername(username) {
      return findBy('username', username);
    },

    findCredentials(email) {
      return findBy('email', email, { includeCredentials: true });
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

      const assignments = entries.map(([key]) => `${key} = ?`).join(', ');
      const values = entries.map(([, value]) => value);

      const result = await query(`UPDATE user SET ${assignments} WHERE id = ?`, [...values, id]);

      return result.affectedRows > 0;
    },

    async delete(id) {
      const result = await query('DELETE FROM user WHERE id = ?', [id]);
      return result.affectedRows > 0;
    },
  };
}
