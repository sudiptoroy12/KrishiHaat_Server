/**
 * In-memory fixed-window rate limiter - no extra dependency (plan 14/16:
 * rate limit on /api/ai and the auth token exchange).
 *
 * Usage: rateLimit({ windowMs, max, keyFn, message })
 *   keyFn  - identifies the caller; defaults to req.ip (trust proxy is on,
 *            so X-Forwarded-For is honored behind a reverse proxy).
 *
 * Exceeding the limit -> 429 with Retry-After, through the centralized
 * error handler like every other ApiError.
 */
import ApiError from "../utils/apiError.js";

export default function rateLimit({
  windowMs = 60_000,
  max = 10,
  keyFn = (req) => req.ip || req.socket?.remoteAddress || "unknown",
  message = "Too many requests - please try again later",
} = {}) {
  const hits = new Map(); // key -> { count, resetAt }

  // Periodic cleanup so abandoned keys cannot grow the map forever.
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }, windowMs);
  timer.unref?.();

  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    const key = String(keyFn(req));

    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;

    if (entry.count > max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfter));
      return next(new ApiError(429, message));
    }
    return next();
  };
}
