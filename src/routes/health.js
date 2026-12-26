/**
 * GET /api/health — liveness + readiness probe.
 * Public: used by dev checks, deployment platforms and monitoring.
 *
 * The app-level middleware intentionally skips /api/health so this probe
 * still answers 200 during a database outage. The handler therefore never
 * awaits the DB: it kicks a fire-and-forget connectDB() (safe to call
 * repeatedly — it reuses an established connection or the in-flight
 * promise) and reports the driver state as it is right now:
 *   readyState 1 -> "connected", 2 -> "connecting", otherwise "disconnected".
 * Only the state word is exposed — never credentials or error details.
 */
import express from "express";
import mongoose from "mongoose";

import { connectDB } from "../config/db.js";
import env from "../config/env.js";

const router = express.Router();

router.get("/", (req, res) => {
  // Fire-and-forget: starts (or reuses) a connection without blocking the
  // probe; rejection is swallowed so a DB outage can never fail this route.
  connectDB().catch(() => {});

  const state = mongoose.connection.readyState; // 0 | 1 | 2 | 3
  res.json({
    status: "ok",
    service: "KrishiHaat API",
    environment: env.NODE_ENV,
    database:
      state === 1 ? "connected" : state === 2 ? "connecting" : "disconnected",
    dbReadyState: state,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

export default router;
