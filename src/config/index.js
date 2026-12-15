function required(name) {
  const value = process.env[name];
  if (!value) throw new Error("Missing environment variable: " + name);
  return value;
}

const secret = required("SECRET_JWT");
if (Buffer.byteLength(secret, "utf8") < 32) {
  throw new Error("SECRET_JWT must contain at least 32 bytes");
}

const port = Number(process.env.PORT || 3331);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid TCP port");
}

const dbHost = process.env.DB_HOST || "127.0.0.1";

export default {
  host: process.env.HOST || "127.0.0.1",
  port,
  isProduction: process.env.NODE_ENV === "production",
  corsOrigin: process.env.CORS_ORIGIN || "",
  db: {
    host: dbHost,
    // Local tutorial only: allow first-time MySQL 8 authentication without TLS.
    allowPublicKeyRetrieval: process.env.NODE_ENV !== "production" && dbHost === "127.0.0.1",
    user: required("DB_USER"),
    password: required("DB_PASSWORD"),
    database: required("DB_DATABASE"),
    waitForConnections: true,
    connectionLimit: 10,
  },
  jwt: {
    secret,
    expiresIn: "1h",
    algorithm: "HS256",
  },
};
