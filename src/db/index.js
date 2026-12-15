import mysql from "mysql2/promise";
import config from "../config/index.js";
import HttpException from "../utils/HttpException.utils.js";

// A pool reuses database connections across HTTP requests.
const pool = mysql.createPool(config.db);

export async function connectDb() {
  // Fail at startup if the database is unavailable or the table is missing.
  await pool.execute("SELECT id FROM user LIMIT 0");
}

// Keep SQL and values separate so user input is never part of the SQL syntax.
export async function dbQuery(sql, values = []) {
  try {
    const [result] = await pool.execute(sql, values);
    return result;
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      throw new HttpException(409, "Username or email already exists");
    }
    if (error.code === "ER_TRUNCATED_WRONG_VALUE_FOR_FIELD") {
      throw new HttpException(422, "Invalid database value");
    }
    throw error;
  }
}

export function closeDb() {
  return pool.end();
}
