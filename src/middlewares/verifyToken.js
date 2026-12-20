/**
 * verifyToken - JWT gate for every protected endpoint (plan 7.2).
 *
 * Reads `Authorization: Bearer <jwt>`, verifies the signature and expiry,
 * and stores ONLY the payload on req.auth = { email }.
 * Role/isVerified are NEVER taken from the token - verifyRole loads them
 * from MongoDB on every request (R3: never trust the client).
 */
import ApiError from "../utils/apiError.js";
import { verifyTokenString } from "../utils/jwt.js";

export default function verifyToken(req, _res, next) {
  const header = req.headers.authorization || "";
  const [scheme, token] = header.split(" ");

  if (scheme !== "Bearer" || !token) {
    return next(new ApiError(401, "Authentication required"));
  }

  try {
    const payload = verifyTokenString(token);
    if (!payload?.email) {
      return next(new ApiError(401, "Invalid token payload"));
    }
    req.auth = { email: String(payload.email).toLowerCase() };
    return next();
  } catch {
    return next(new ApiError(401, "Session expired or token invalid"));
  }
}
