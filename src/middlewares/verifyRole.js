/**
 * Role/verification middlewares - run AFTER verifyToken (Challenge 2).
 *
 * Every check re-reads the user from MongoDB - the JWT carries only the
 * email, so a tampered/stale token can never grant a role (R3).
 *
 *   verifyUser      - any authenticated role (owner of "my" resources)
 *   verifyOperator  - operator or admin (batch management)
 *   verifyAdmin     - admin only (platform management)
 *   requireVerified - operator must be admin-verified (batch management gate)
 *
 * The loaded user is attached once as req.user for the controller/service.
 */
import ApiError from "../utils/apiError.js";
import User from "../modules/user/model.js";

/** Load the user document for req.auth.email (called once per request). */
async function loadUser(req) {
  if (req.user) return req.user;
  if (!req.auth?.email) {
    throw new ApiError(401, "Authentication required");
  }
  const user = await User.findOne({ email: req.auth.email }).lean();
  if (!user) {
    throw new ApiError(401, "Account not found");
  }
  req.user = user;
  return user;
}

export async function verifyUser(req, _res, next) {
  try {
    await loadUser(req);
    next();
  } catch (err) {
    next(err);
  }
}

export async function verifyOperator(req, _res, next) {
  try {
    const user = await loadUser(req);
    // Plan 7.3: batch management is operator-only - admins get read-only
    // views through the /admin/* endpoints instead.
    if (user.role !== "operator") {
      throw new ApiError(403, "Operator access required");
    }
    next();
  } catch (err) {
    next(err);
  }
}

export async function verifyAdmin(req, _res, next) {
  try {
    const user = await loadUser(req);
    if (user.role !== "admin") {
      throw new ApiError(403, "Admin access required");
    }
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Batch-management gate: the operator account must have been verified by an
 * admin (isVerified is only ever written by PATCH /api/admin/users/:id/verify).
 * Runs after verifyOperator, so anything but an operator here is a bug -
 * still rejected defensively (plan 7.3).
 */
export async function requireVerified(req, _res, next) {
  try {
    const user = await loadUser(req);
    if (user.role !== "operator") {
      throw new ApiError(403, "Operator access required");
    }
    if (!user.isVerified) {
      throw new ApiError(403, "Account not verified yet - waiting for admin verification");
    }
    next();
  } catch (err) {
    next(err);
  }
}
