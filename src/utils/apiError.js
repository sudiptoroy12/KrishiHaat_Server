/**
 * ApiError — an operational error with an HTTP status code.
 * Throw it from services/controllers; the centralized error handler
 * turns it into a JSON response with that status.
 */
class ApiError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

module.exports = ApiError;
