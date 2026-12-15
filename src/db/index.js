import mysql from "mysql2/promise";
import config from "../config/index.js";
import HttpException from "../utils/HttpException.utils.js";

// The pool reuses database connections across HTTP requests.
const pool = mysql.createPool(config.db);

export async function connectDb() {
  // Fail at startup if the database or tutorial schema is unavailable.
  await pool.execute("SELECT id, username, password, first_name, last_name, email, role, age FROM user LIMIT 0");
}

// SQL values are sent separately from the SQL statement.
export async function dbQuery(sql, values = []) {
  try {
    const [result] = await pool.execute(sql, values);
    return result;
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      throw new HttpException(409, "Username or email already exists");
    }
    if (["ER_TRUNCATED_WRONG_VALUE_FOR_FIELD", "ER_DATA_TOO_LONG", "ER_WARN_DATA_OUT_OF_RANGE", "ER_CHECK_CONSTRAINT_VIOLATED"].includes(error.code)) {
      throw new HttpException(422, "Invalid database value");
    }
    throw error;
  }
}

export function closeDb() {
  return pool.end();
}
