import helmet from "helmet";
import hpp from "hpp";
import cors from "cors";
import rateLimit from "express-rate-limit";

export default function applySecurity(app) {
  app.use(helmet());
  app.use(hpp());
  // Permissive CORS is convenient for local learning; restrict it in production.
  app.use(cors());
  // This in-memory limiter is suitable for a single tutorial server.
  app.use(rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 100,
    standardHeaders: "draft-7",
    legacyHeaders: false,
  }));
}
