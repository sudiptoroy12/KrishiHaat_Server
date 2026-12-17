/**
 * Minimal request logger (development only) — no extra dependency.
 * Logs: METHOD /path → status (ms)
 */
const env = require("../config/env");

function requestLogger(req, res, next) {
  if (env.isProduction) return next();

  const start = Date.now();
  res.on("finish", () => {
    console.log(`${req.method} ${req.originalUrl} → ${res.statusCode} (${Date.now() - start}ms)`);
  });
  next();
}

module.exports = requestLogger;
