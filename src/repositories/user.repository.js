const PUBLIC_COLUMNS = 'id, username, first_name, last_name, email, role, age';
const MUTABLE = new Set(['username', 'first_name', 'last_name', 'email', 'role', 'age', 'password']);

export function createUserRepository(query) {
  async function findBy(column, value, credentials = false) {
    const rows = await query(`SELECT ${PUBLIC_COLUMNS}${credentials ? ', password' : ''} FROM user WHERE ${column} = ? LIMIT 1`, [value]);
    return rows[0];
  }
  return {
    list: ({ limit, after }) => query(`SELECT ${PUBLIC_COLUMNS} FROM user WHERE id > ? ORDER BY id LIMIT ?`, [after, limit]),
    findById: id => findBy('id', id),
    findByUsername: username => findBy('username', username),
    findCredentials: email => findBy('email', email, true),
    create: ({ username, password, first_name, last_name, email, age = 0 }) => query(
      'INSERT INTO user (username, password, first_name, last_name, email, age, role) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [username, password, first_name, last_name, email, age, 'SuperUser']),
    async update(id, updates) {
      const entries = Object.entries(updates);
      if (!entries.length || entries.some(([key]) => !MUTABLE.has(key))) throw new TypeError('Invalid update fields');
      return query(`UPDATE user SET ${entries.map(([key]) => `${key} = ?`).join(', ')} WHERE id = ?`, [...entries.map(([, value]) => value), id]);
    },
    delete: id => query('DELETE FROM user WHERE id = ?', [id]),
  };
}
