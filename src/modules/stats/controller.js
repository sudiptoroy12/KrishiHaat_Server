/**
 * Stats controllers - thin: call the service with the JWT-scoped actor,
 * respond with { success, ...stats }.
 */
import { ok } from "../../utils/respond.js";
import * as statsService from "./service.js";

/** GET /api/user/stats - the caller's own dashboard numbers. */
export async function user(req, res, next) {
  try {
    const stats = await statsService.userStats(req.user);
    return ok(res, stats);
  } catch (err) {
    return next(err);
  }
}

/** GET /api/operator/stats - the operator's own batches only. */
export async function operator(req, res, next) {
  try {
    const stats = await statsService.operatorStats(req.user);
    return ok(res, stats);
  } catch (err) {
    return next(err);
  }
}

/** GET /api/admin/stats - platform KPIs + orders-per-month chart. */
export async function admin(_req, res, next) {
  try {
    const stats = await statsService.adminStats();
    return ok(res, stats);
  } catch (err) {
    return next(err);
  }
}
