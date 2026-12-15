import HttpException from "./HttpException.utils.js";
import Role from "./userRoles.utils.js";

export function checkPermissions(user, requestedId, policy = "authenticated") {
  if (policy === "authenticated") return;
  if (!["admin", "owner-or-admin"].includes(policy)) throw new HttpException(403, "Forbidden");
  if (user.role === Role.Admin) return;
  if (policy === "owner-or-admin" && String(requestedId) === String(user.id)) return;
  throw new HttpException(403, "Forbidden");
}
