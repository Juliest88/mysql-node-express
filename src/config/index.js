import dotenv from "dotenv";
// Init environment variables
dotenv.config();

const jwtSecret = process.env.SECRET_JWT;
if (!jwtSecret || Buffer.byteLength(jwtSecret, "utf8") < 32) throw new Error("SECRET_JWT must contain at least 32 bytes");

const config = {
  port: Number(process.env.PORT || 3331),
  db: {
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_DATABASE,
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_CONN_LIMIT || 10),
  },
  jwt: {
    secret: jwtSecret,
    expiresIn: process.env.JWT_EXPIRES_IN || "1h",
    algorithm: "HS256",
  },
};

export default config;
