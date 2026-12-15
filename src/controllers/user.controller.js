import bcrypt from "bcryptjs";
import { validationResult } from "express-validator";
import jwt from "jsonwebtoken";
import config from "../config/index.js";
import UserModel from "../models/user.model.js";
import HttpException from "../utils/HttpException.utils.js";

const DUMMY_HASH = bcrypt.hashSync("invalid-account-placeholder", 12);

class UserController {
  #excludePassword(user) {
    const { password, ...userWithoutPassword } = user;
    return userWithoutPassword;
  }

  #generateAuthToken(userId) {
    const { secret, expiresIn, algorithm } = config.jwt;
    return jwt.sign({ user_id: userId.toString() }, secret, {
      expiresIn,
      algorithm,
    });
  }

  #validateRequest(req) {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      // Do not return the submitted values: they may contain passwords.
      const details = errors.array().map(({ path }) => ({ field: path || "body" }));
      throw new HttpException(400, "Validation failed", details);
    }
  }

  async #hashPassword(password) {
    if (password) {
      return await bcrypt.hash(password, 12);
    }
    return password;
  }

  getAllUsers = async (req, res) => {
    const userList = await UserModel.find();
    const sanitizedUsers = userList.map((user) => this.#excludePassword(user));
    res.send(sanitizedUsers);
  };

  getUserById = async (req, res) => {
    const user = await UserModel.findOne({ id: req.params.id });
    if (!user) {
      throw new HttpException(404, "User not found");
    }
    res.send(this.#excludePassword(user));
  };

  getUserByUsername = async (req, res) => {
    const user = await UserModel.findOne({ username: req.params.username });
    if (!user) {
      throw new HttpException(404, "User not found");
    }
    res.send(this.#excludePassword(user));
  };

  getCurrentUser = async (req, res) => {
    res.send(this.#excludePassword(req.currentUser));
  };

  createUser = async (req, res) => {
    this.#validateRequest(req);
    const { username, password, first_name, last_name, email, age } = req.body;
    const userData = { username, password, first_name, last_name, email, age };
    userData.password = await this.#hashPassword(userData.password);
    const result = await UserModel.create(userData);
    if (!result) {
      throw new HttpException(500, "Something went wrong");
    }
    res.status(201).send("User was created!");
  };

  updateUser = async (req, res) => {
    this.#validateRequest(req);
    const { password } = req.body;
    const updates = Object.fromEntries(['username', 'first_name', 'last_name', 'email', 'age'].filter((key) => Object.hasOwn(req.body, key)).map((key) => [key, req.body[key]]));
    if (password) {
      updates.password = await this.#hashPassword(password);
    }
    const result = await UserModel.update(updates, req.params.id);
    if (!result?.affectedRows) {
      throw new HttpException(404, "User not found");
    }
    res.send({ message: "User updated successfully" });
  };

  deleteUser = async (req, res) => {
    const result = await UserModel.delete(req.params.id);
    if (!result) {
      throw new HttpException(404, "User not found");
    }
    res.send("User has been deleted");
  };

  userLogin = async (req, res) => {
    this.#validateRequest(req);
    const { email, password } = req.body;
    const user = await UserModel.findOne({ email });
    const isMatch = await bcrypt.compare(password, user?.password ?? DUMMY_HASH);
    if (!user || !isMatch) {
      throw new HttpException(401, "Invalid credentials");
    }
    const token = this.#generateAuthToken(user.id);
    res.send({ ...this.#excludePassword(user), token });
  };
}

const userController = new UserController();
export default userController;
