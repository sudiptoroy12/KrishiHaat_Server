/**
 * JWT helpers - our API token (HS256, JWT_SECRET from env).
 * The payload carries ONLY the email (plan 7.2) - role is never trusted
 * from the token; every request re-reads the user from MongoDB (R3).
 */
import jwt from "jsonwebtoken";
import env from "../config/env.js";

/** Sign a token for an authenticated user. */
export function signToken(email) {
  return jwt.sign({ email }, env.JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: env.JWT_EXPIRES_IN,
  });
}

/** Verify a token; throws on expiry/invalid signature. */
export function verifyTokenString(token) {
  return jwt.verify(token, env.JWT_SECRET, { algorithms: ["HS256"] });
}
