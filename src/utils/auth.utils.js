import UserModel from "../models/user.model.js";
import HttpException from "./HttpException.utils.js";
export { checkPermissions } from "./permissions.utils.js";

export function extractBearer(authHeader = "") {
  const [scheme, token, extra] = String(authHeader).trim().split(/\s+/);
  if (scheme.toLowerCase() !== "bearer" || !token || extra) {
    throw new HttpException(401, "Invalid authorization header");
  }
  return token;
}

export async function loadUser(decoded) {
  const userId = decoded?.user_id;
  if (typeof userId !== "string" || !/^[1-9]\d{0,9}$/.test(userId) ||
      Number(userId) > 2147483647 || !Number.isFinite(decoded.exp)) {
    throw new HttpException(401, "Invalid token payload");
  }
  const user = await UserModel.findById(Number(userId));
  if (!user) throw new HttpException(401, "Authentication failed");
  return user;
}
