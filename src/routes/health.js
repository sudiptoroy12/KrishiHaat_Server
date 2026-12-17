/**
 * GET /api/health — liveness + readiness probe.
 * Public: used by dev checks, deployment platforms and monitoring.
 */
import express from "express";
import { isDbConnected } from "../config/db.js";
import env from "../config/env.js";

const router = express.Router();

router.get("/", (req, res) => {
  res.json({
    status: "ok",
    service: "KrishiHaat API",
    environment: env.NODE_ENV,
    database: isDbConnected() ? "connected" : "disconnected",
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

export default router;
