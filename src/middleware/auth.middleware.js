import jwt from "jsonwebtoken";
import config from "../config/index.js";
import HttpException from "../utils/HttpException.utils.js";
import { checkPermissions, extractBearer, loadUser } from "../utils/auth.utils.js";

const auth = (policy = "authenticated") => async (req, res, next) => {
  const token = extractBearer(req.headers.authorization);
  let decoded;
  try {
    decoded = jwt.verify(token, config.jwt.secret, { algorithms: [config.jwt.algorithm] });
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) throw new HttpException(401, "Invalid or expired token");
    throw error;
  }
  const user = await loadUser(decoded);
  checkPermissions(user, req.params.id, policy);
  req.currentUser = user;
  next();
};
export default auth;
