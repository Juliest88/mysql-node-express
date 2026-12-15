import helmet from "helmet";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import config from "../config/index.js";

// Helmet protects the API and Swagger UI. Local HTTP does not need HSTS
// or automatic upgrades to HTTPS, but the rest of CSP remains enabled.
export function applySecurity(app) {
  app.use(helmet({
    strictTransportSecurity: config.isProduction,
    contentSecurityPolicy: {
      directives: {
        upgradeInsecureRequests: config.isProduction ? [] : null,
      },
    },
  }));

  // Only enable cross-origin browser requests when a frontend is configured.
  if (config.corsOrigin) {
    app.use(cors({ origin: config.corsOrigin }));
  }
}

// One in-memory limiter per policy. Use a shared store for multiple servers.
export function createLimiter(limit) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { type: "error", status: 429, message: "Too many requests; try again later" },
  });
}
