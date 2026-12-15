// Only these fixed column names can be used to build an UPDATE statement.
const UPDATE_FIELDS = new Set(["username", "password", "first_name", "last_name", "email", "age"]);

export function buildUpdate(updates) {
  const entries = Object.entries(updates);
  if (!entries.length || entries.some(([key]) => !UPDATE_FIELDS.has(key))) {
    throw new TypeError("Invalid update fields");
  }
  return {
    columnSet: entries.map(([key]) => "`" + key + "` = ?").join(", "),
    values: entries.map(([, value]) => value),
  };
}
