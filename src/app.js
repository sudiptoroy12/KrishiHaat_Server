/**
 * Express application (ES Modules) — middleware pipeline and route mounting.
 * This file only wires things together; business logic lives in modules.
 *
 * Pipeline:
 *   security headers → CORS allowlist → body parsers → request log
 *   → /api routes → 404 → centralized error handler
 */
import express from "express";
import cors from "cors";

import env from "./config/env.js";
import apiRoutes from "./routes/index.js";
import requestLogger from "./middlewares/logger.js";
import notFound from "./middlewares/notFound.js";
import errorHandler from "./middlewares/errorHandler.js";

const app = express();

// Behind a reverse proxy (Render / Railway / Nginx) trust X-Forwarded-* headers.
app.set("trust proxy", 1);
// Do not advertise the framework.
app.disable("x-powered-by");

// CORS — only origins from the CLIENT_URL allowlist may call this API.
app.use(
  cors({
    origin: env.ALLOWED_ORIGINS,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  })
);

// Body parsers (JSON for APIs, urlencoded for SSLCommerz callbacks).
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: true, limit: "100kb" }));

// Request logging (development only).
app.use(requestLogger);

// Service info.
app.get("/", (req, res) => {
  res.json({
    name: "KrishiHaat API",
    version: "1.0.0",
    description: "Farm-to-Home Harvest Pre-Order Platform",
    health: "/api/health",
  });
});

// All API routes.
app.use("/api", apiRoutes);

// 404 → centralized error handler.
app.use(notFound);
app.use(errorHandler);

export default app;
