import express from "express";
import { readFileSync } from "node:fs";
import swaggerUi from "swagger-ui-express";
import errorMiddleware from "./middleware/error.middleware.js";
import notFound from "./middleware/notFound.middleware.js";
import { applySecurity, createLimiter } from "./middleware/security.js";
import router from "./routes/index.js";

const app = express();
const swaggerDocument = JSON.parse(
  readFileSync(new URL("./config/swagger.json", import.meta.url), "utf8")
);

// Apply headers before parsing requests, including malformed requests.
applySecurity(app);

// Welcome endpoint.
app.get("/", (req, res) => {
  res.json({ message: "Welcome to the REST API!" });
});

// Do not cache API responses containing account data or access tokens.
app.use("/api/v1", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

// Limit requests before parsing their bodies.
app.use("/api/v1", createLimiter(300), express.json({ limit: "16kb", inflate: false }), router);

// Serve the interactive API documentation on the same origin.
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerDocument));

// These middleware functions must come after the routes.
app.use(notFound);
app.use(errorMiddleware);

export default app;
