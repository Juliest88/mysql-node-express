import express from "express";
import userController from "../controllers/user.controller.js";
import auth from "../middleware/auth.middleware.js";
import { createLimiter } from "../middleware/security.js";
import {
  createUserSchema, updateUserSchema, validateLogin,
  validateId, validateUsername, validateRequest,
} from "../middleware/validators/userValidator.middleware.js";

const router = express.Router();
const loginLimiter = createLimiter(10);
const registrationLimiter = createLimiter(10);

// Public endpoints.
router.post("/", registrationLimiter, createUserSchema, validateRequest, userController.createUser);
router.post("/login", loginLimiter, validateLogin, validateRequest, userController.userLogin);

// Protected endpoints.
router.get("/whoami", auth(), userController.getCurrentUser);
router.get("/", auth("admin"), userController.getAllUsers);
router.get("/username/:username", auth("admin"), validateUsername, userController.getUserByUsername);
router.get("/id/:id", validateId, auth("owner-or-admin"), userController.getUserById);
router.patch("/id/:id", validateId, auth("owner-or-admin"), updateUserSchema, validateRequest, userController.updateUser);
router.delete("/id/:id", validateId, auth("owner-or-admin"), userController.deleteUser);

export default router;
