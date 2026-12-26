/**
 * Express application (ES Modules) - middleware pipeline and route mounting.
 * This file only wires things together; business logic lives in modules.
 *
 * Pipeline:
 *   security headers -> CORS allowlist -> Stripe webhook raw body -> JSON parsers
 *   -> request log -> /api routes -> 404 -> centralized error handler
 */
import express from "express";
import cors from "cors";
import { connectDB } from "./config/db.js";

import env from "./config/env.js";
import apiRoutes from "./routes/index.js";
import requestLogger from "./middlewares/logger.js";
import securityHeaders from "./middlewares/security.js";
import notFound from "./middlewares/notFound.js";
import errorHandler from "./middlewares/errorHandler.js";

const app = express();

// Behind a reverse proxy (Render / Railway / Nginx) trust X-Forwarded-* headers.
app.set("trust proxy", 1);
// Do not advertise the framework.
app.disable("x-powered-by");

// Hardening headers on every response.
app.use(securityHeaders);

// CORS - only origins from the CLIENT_URL allowlist may call this API.
// Credentials are OFF (plan 13.8): sessions travel as Bearer headers via
// Better Auth's bearer plugin, so no cookies cross the origin boundary.
app.use(
  cors({
    origin: env.ALLOWED_ORIGINS,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: false,
  })
);

// Ensure MongoDB is connected before database-dependent API requests.
app.use(async (req, res, next) => {
  // Health checks should remain available during database outages.
  if (req.path === "/api/health") {
    return next();
  }

  try {
    await connectDB();
    next();
  } catch (error) {
    next(error);
  }
});

// Stripe webhook needs the RAW body for signature verification
// (DEVELOPMENT_PLAN.md 9.1) - must be registered BEFORE express.json.
// Both path spellings get the raw parser: the production Stripe endpoint is
// configured as /api/payments/webhook (plural) while docs, tests and local
// `stripe listen` use /api/payment/webhook (singular).
app.use(
  "/api/payment/webhook",
  express.raw({ type: "application/json", limit: "256kb" })
);
app.use(
  "/api/payments/webhook",
  express.raw({ type: "application/json", limit: "256kb" })
);

// Image uploads arrive as base64 JSON and exceed the 100kb default, so
// /api/uploads gets its own larger parser FIRST; body-parser skips an
// already-parsed body, so every other route keeps the tight global limit.
app.use("/api/uploads", express.json({ limit: "12mb" }));

// Body parsers (JSON for APIs, urlencoded for form posts).
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: true, limit: "100kb" }));

// Structured request log (skips health checks).
app.use(requestLogger);

// All API endpoints.
app.use("/api", apiRoutes);

// 404 + centralized error handler (must be last).
app.use(notFound);
app.use(errorHandler);

export default app;
