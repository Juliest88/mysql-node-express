import test from "node:test";
import assert from "node:assert/strict";
import { buildWhere, buildUpdate } from "../src/utils/common.utils.js";
test("filters use AND and bound values", () => {
  assert.deepEqual(buildWhere({ id: 1, email: "a@example.com" }), {
    columnSet: "`id` = ? AND `email` = ?", values: [1, "a@example.com"]
  });
});
test("updates use commas and reject role changes", () => {
  assert.deepEqual(buildUpdate({ age: 25, first_name: "Ada" }), {
    columnSet: "`age` = ?, `first_name` = ?", values: [25, "Ada"]
  });
  assert.throws(() => buildUpdate({ role: "Admin" }), TypeError);
});
test("unknown and empty columns are rejected", () => {
  assert.throws(() => buildWhere({}), TypeError);
  assert.throws(() => buildWhere({ unexpected: 1 }), TypeError);
  assert.throws(() => buildUpdate(null), TypeError);
});
