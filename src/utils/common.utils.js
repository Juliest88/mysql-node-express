const FILTER_FIELDS = new Set(["id", "username", "email"]);
const UPDATE_FIELDS = new Set(["username", "password", "first_name", "last_name", "email", "age"]);

function buildColumnSet(object, allowed, separator) {
  if (!object || typeof object !== "object" || Array.isArray(object)) throw new TypeError("Expected an object");
  const entries = Object.entries(object);
  if (!entries.length || entries.some(([key]) => !allowed.has(key))) throw new TypeError("Invalid or empty column set");
  return {
    columnSet: entries.map(([key]) => "`" + key + "` = ?").join(separator),
    values: entries.map(([, value]) => value),
  };
}
export const buildWhere = (filters) => buildColumnSet(filters, FILTER_FIELDS, " AND ");
export const buildUpdate = (updates) => buildColumnSet(updates, UPDATE_FIELDS, ", ");
