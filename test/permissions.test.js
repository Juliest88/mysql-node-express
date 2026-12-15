import test from "node:test";
import assert from "node:assert/strict";
import { checkPermissions } from "../src/utils/permissions.utils.js";
const user = { id: 1, role: "SuperUser" };
const admin = { id: 2, role: "Admin" };
test("regular users cannot list accounts or access another account", () => {
  assert.throws(() => checkPermissions(user, undefined, "admin"), { status: 403 });
  assert.throws(() => checkPermissions(user, 2, "owner-or-admin"), { status: 403 });
});
test("owner and admin access is explicit", () => {
  assert.doesNotThrow(() => checkPermissions(user, 1, "owner-or-admin"));
  assert.doesNotThrow(() => checkPermissions(admin, 1, "owner-or-admin"));
  assert.doesNotThrow(() => checkPermissions(admin, undefined, "admin"));
});
test("unknown policies fail closed", () => {
  assert.throws(() => checkPermissions(admin, 1, "unexpected"), { status: 403 });
});
