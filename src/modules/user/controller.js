/**
 * User controllers - thin: parse input, call the service, shape the response.
 * Business rules live in service.js; errors go through next() to the
 * centralized error handler.
 */
import { ok } from "../../utils/respond.js";
import * as userService from "./service.js";

/** POST /api/auth/token - Better Auth session -> our JWT (plan 7.3). */
export async function exchangeToken(req, res, next) {
  try {
    const result = await userService.exchangeSession(req.headers);
    return ok(res, result); // { success, token, user }
  } catch (err) {
    return next(err);
  }
}

/** POST /api/auth/demo-login - env-only demo credentials -> Better Auth -> JWT. */
export async function demoLogin(req, res, next) {
  try {
    const result = await userService.loginDemoAccount(req.body ?? {});
    return ok(res, result); // { success, token, sessionToken, user }
  } catch (err) {
    return next(err);
  }
}

/** GET /api/profile */
export async function getProfile(req, res, next) {
  try {
    const user = await userService.getProfile(req.auth.email);
    return ok(res, { user });
  } catch (err) {
    return next(err);
  }
}

/** PATCH /api/profile - whitelisted fields only. */
export async function updateProfile(req, res, next) {
  try {
    const user = await userService.updateProfile(req.auth.email, req.body ?? {});
    return ok(res, { user });
  } catch (err) {
    return next(err);
  }
}

/** GET /api/admin/users?role=&search= */
export async function listUsers(req, res, next) {
  try {
    const users = await userService.listUsers({
      role: req.query.role,
      search: req.query.search,
    });
    return ok(res, { users, total: users.length });
  } catch (err) {
    return next(err);
  }
}

/** PATCH /api/admin/users/:id/verify - body { isVerified: boolean } */
export async function verifyUserAccount(req, res, next) {
  try {
    const user = await userService.verifyAccount(req.params.id, req.body?.isVerified);
    return ok(res, { user });
  } catch (err) {
    return next(err);
  }
}
