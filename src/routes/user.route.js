import express from "express";
import rateLimit from "express-rate-limit";
import userController from "../controllers/user.controller.js";
import auth from "../middleware/auth.middleware.js";
import { createUserSchema, updateUserSchema, validateLogin, validateId } from "../middleware/validators/userValidator.middleware.js";

const router = express.Router();
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false });

router.get("/", auth("admin"), userController.getAllUsers);
router.get("/id/:id", validateId, auth("owner-or-admin"), userController.getUserById);
router.get("/username/:username", auth("admin"), userController.getUserByuserName);
router.get("/whoami", auth(), userController.getCurrentUser);
router.post("/", authLimiter, createUserSchema, userController.createUser);
router.patch("/id/:id", validateId, auth("owner-or-admin"), updateUserSchema, userController.updateUser);
router.delete("/id/:id", validateId, auth("owner-or-admin"), userController.deleteUser);
router.post("/login", authLimiter, validateLogin, userController.userLogin);

export default router;
