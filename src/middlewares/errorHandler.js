/**
 * Centralized error handler (ES Modules).
 * Every error in the app funnels here and leaves as a single JSON shape:
 *   { success: false, message: string }
 *
 * Handles: ApiError, Mongoose validation/cast/duplicate-key errors,
 * malformed JSON, and unexpected 500s.
 */
import env from "../config/env.js";

// Express identifies error handlers by their 4-arg signature; `next` must stay.
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  let statusCode = err.statusCode || err.status || 500;
  let message = err.message || "Internal server error";

  // Mongoose: schema validation
  if (err.name === "ValidationError" && err.errors) {
    statusCode = 400;
    message = Object.values(err.errors)
      .map((e) => e.message)
      .join(", ");
  }
  // Mongoose: invalid ObjectId / bad cast
  else if (err.name === "CastError") {
    statusCode = 400;
    message = `Invalid value for "${err.path}": ${err.value}`;
  }
  // MongoDB: duplicate unique index (e.g. crop name, email)
  else if (err.code === 11000) {
    statusCode = 400;
    const field = Object.keys(err.keyValue || {})[0] || "field";
    message = `Duplicate value for "${field}"`;
  }
  // Body-parser: malformed JSON body
  else if (err.type === "entity.parse.failed") {
    statusCode = 400;
    message = "Invalid JSON in request body";
  }
  // Body-parser: payload too large
  else if (err.type === "entity.too.large") {
    statusCode = 413;
    message = "Request body too large";
  }

  if (statusCode >= 500) {
    console.error(`✖ ${req.method} ${req.originalUrl} → ${statusCode}`);
    console.error(err);
  } else {
    console.warn(`⚠ ${req.method} ${req.originalUrl} → ${statusCode}: ${message}`);
  }

  res.status(statusCode).json({
    success: false,
    message,
    // Stack trace only while developing — never leak it in production.
    ...(env.isProduction ? {} : { stack: err.stack }),
  });
}

export default errorHandler;
