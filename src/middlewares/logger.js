/**
 * Minimal request logger (development only) — no extra dependency.
 * Logs: METHOD /path → status (ms)
 */
import env from "../config/env.js";

function requestLogger(req, res, next) {
  if (env.isProduction) return next();

  const start = Date.now();
  res.on("finish", () => {
    console.log(`${req.method} ${req.originalUrl} → ${res.statusCode} (${Date.now() - start}ms)`);
  });
  next();
}

export default requestLogger;
