import { dbQuery } from "../db/index.js";
import { buildUpdate } from "../utils/common.utils.js";
import Role from "../utils/userRoles.utils.js";

// Public queries never retrieve the password hash.
const PUBLIC_FIELDS = "id, username, first_name, last_name, email, role, age";

class UserModel {
  async findAll() {
    return dbQuery(`SELECT ${PUBLIC_FIELDS} FROM user ORDER BY id LIMIT 100`);
  }

  async findById(id) {
    const [user] = await dbQuery(`SELECT ${PUBLIC_FIELDS} FROM user WHERE id = ?`, [id]);
    return user;
  }

  async findByUsername(username) {
    const [user] = await dbQuery(`SELECT ${PUBLIC_FIELDS} FROM user WHERE username = ?`, [username]);
    return user;
  }

  async findByEmailForLogin(email) {
    const [user] = await dbQuery(
      `SELECT ${PUBLIC_FIELDS}, password FROM user WHERE email = ?`,
      [email]
    );
    return user;
  }

  async create({ username, password, first_name, last_name, email, age = 0 }) {
    const result = await dbQuery(
      "INSERT INTO user (username, password, first_name, last_name, email, role, age) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [username, password, first_name, last_name, email, Role.Member, age]
    );
    return result.insertId;
  }

  async update(updates, id) {
    const { columnSet, values } = buildUpdate(updates);
    const result = await dbQuery(`UPDATE user SET ${columnSet} WHERE id = ?`, [...values, id]);
    return result.affectedRows;
  }

  async delete(id) {
    const result = await dbQuery("DELETE FROM user WHERE id = ?", [id]);
    return result.affectedRows;
  }
}

export default new UserModel();
