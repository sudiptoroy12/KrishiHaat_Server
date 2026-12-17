/**
 * GET /api/health — liveness + readiness probe.
 * Public: used by dev checks, deployment platforms and monitoring.
 */
const express = require("express");
const { isDbConnected } = require("../config/db");
const env = require("../config/env");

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

module.exports = router;
