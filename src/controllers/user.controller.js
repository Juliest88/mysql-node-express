import bcrypt from "bcryptjs";
import { matchedData } from "express-validator";
import jwt from "jsonwebtoken";
import config from "../config/index.js";
import UserModel from "../models/user.model.js";
import HttpException from "../utils/HttpException.utils.js";

const PASSWORD_ROUNDS = 12;
// Compare against a dummy hash when no account is found to reduce timing differences.
const DUMMY_HASH = bcrypt.hashSync("invalid-account-placeholder", PASSWORD_ROUNDS);

class UserController {
  getAllUsers = async (req, res) => {
    res.json(await UserModel.findAll());
  };

  getUserById = async (req, res) => {
    const user = await UserModel.findById(req.params.id);
    if (!user) throw new HttpException(404, "User not found");
    res.json(user);
  };

  getUserByUsername = async (req, res) => {
    const user = await UserModel.findByUsername(req.params.username);
    if (!user) throw new HttpException(404, "User not found");
    res.json(user);
  };

  getCurrentUser = async (req, res) => {
    res.json(req.currentUser);
  };

  createUser = async (req, res) => {
    const { confirm_password, password, ...profile } = matchedData(req, { locations: ["body"] });
    const passwordHash = await bcrypt.hash(password, PASSWORD_ROUNDS);
    const id = await UserModel.create({ ...profile, password: passwordHash });
    res.status(201).location("/api/v1/users/id/" + id).json({ id, message: "User created" });
  };

  updateUser = async (req, res) => {
    const { confirm_password, password, ...updates } = matchedData(req, { locations: ["body"] });
    if (password !== undefined) updates.password = await bcrypt.hash(password, PASSWORD_ROUNDS);
    const affectedRows = await UserModel.update(updates, req.params.id);
    if (!affectedRows) throw new HttpException(404, "User not found");
    res.json({ message: "User updated" });
  };

  deleteUser = async (req, res) => {
    const affectedRows = await UserModel.delete(req.params.id);
    if (!affectedRows) throw new HttpException(404, "User not found");
    res.status(204).end();
  };

  userLogin = async (req, res) => {
    const { email, password } = matchedData(req, { locations: ["body"] });
    const user = await UserModel.findByEmailForLogin(email);
    const isMatch = await bcrypt.compare(password, user?.password ?? DUMMY_HASH);
    if (!user || !isMatch) throw new HttpException(401, "Invalid credentials");

    const { secret, expiresIn, algorithm } = config.jwt;
    const token = jwt.sign({ user_id: String(user.id) }, secret, { expiresIn, algorithm });

    const { password: passwordHash, ...profile } = user;
    res.json({ ...profile, token });
  };
}

export default new UserController();
