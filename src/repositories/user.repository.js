const PUBLIC_COLUMNS = [
  'id',
  'username',
  'first_name',
  'last_name',
  'email',
  'role',
  'age',
  'created_at',
  'updated_at',
].join(', ');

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

const DEFAULT_ROLE = 'SuperUser';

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

    async create({
      username,
      password,
      first_name,
      last_name,
      email,
      age = 0,
      role = DEFAULT_ROLE,
    }) {
      const result = await query(
        `INSERT INTO user (username, password, first_name, last_name, email, age, role)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [username, password, first_name, last_name, email, age, role],
      );

      return result.insertId;
    },

    async update(id, updates) {
      const entries = Object.entries(updates ?? {}).filter(([, value]) => value !== undefined);

      if (entries.length === 0 || entries.some(([key]) => !MUTABLE_COLUMNS.has(key))) {
        throw new TypeError('Invalid or empty update fields');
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
