/**
 * Batch controllers - thin: parse query/params/body, call the service.
 */
import { created, ok } from "../../utils/respond.js";
import * as batchService from "./service.js";

/** GET /api/batches - public list (Challenges 1 + 3). */
export async function list(req, res, next) {
  try {
    const result = await batchService.listBatches({
      search: req.query.search,
      category: req.query.category,
      district: req.query.district,
      sort: req.query.sort,
      page: req.query.page,
      limit: req.query.limit,
      status: req.query.status,
      defaultStatus: "open", // public default: only open batches
    });
    return ok(res, result);
  } catch (err) {
    return next(err);
  }
}

/** GET /api/batches/mine - operator's own batches (all statuses). */
export async function listMine(req, res, next) {
  try {
    const result = await batchService.listBatches({
      search: req.query.search,
      category: req.query.category,
      district: req.query.district,
      sort: req.query.sort,
      page: req.query.page,
      limit: req.query.limit,
      status: req.query.status,
      operatorEmail: req.user.email, // from the JWT - never from the query
    });
    return ok(res, result);
  } catch (err) {
    return next(err);
  }
}

/** GET /api/admin/batches - admin read-only list (all statuses). */
export async function adminList(req, res, next) {
  try {
    const result = await batchService.listBatches({
      search: req.query.search,
      category: req.query.category,
      district: req.query.district,
      sort: req.query.sort,
      page: req.query.page,
      limit: req.query.limit,
      status: req.query.status,
    });
    return ok(res, result);
  } catch (err) {
    return next(err);
  }
}

/** GET /api/batches/:id - public details. */
export async function get(req, res, next) {
  try {
    const batch = await batchService.getBatch(req.params.id);
    return ok(res, { batch });
  } catch (err) {
    return next(err);
  }
}

/** POST /api/batches - verified operator. */
export async function create(req, res, next) {
  try {
    const batch = await batchService.createBatch(req.user, req.body ?? {});
    return created(res, { batch });
  } catch (err) {
    return next(err);
  }
}

/** PATCH /api/batches/:id - owner operator, while open. */
export async function update(req, res, next) {
  try {
    const batch = await batchService.updateBatch(req.user, req.params.id, req.body ?? {});
    return ok(res, { batch });
  } catch (err) {
    return next(err);
  }
}

/** DELETE /api/batches/:id - owner operator, no active orders. */
export async function remove(req, res, next) {
  try {
    const result = await batchService.deleteBatch(req.user, req.params.id);
    return ok(res, result);
  } catch (err) {
    return next(err);
  }
}

/** PATCH /api/batches/:id/status - owner operator (plan 9.5). */
export async function changeStatus(req, res, next) {
  try {
    const batch = await batchService.changeBatchStatus(
      req.user,
      req.params.id,
      req.body?.status
    );
    return ok(res, { batch });
  } catch (err) {
    return next(err);
  }
}

/** GET /api/batches/:id/orders - owner operator buyer list. */
export async function orders(req, res, next) {
  try {
    const result = await batchService.getBatchOrders(req.user, req.params.id);
    return ok(res, result);
  } catch (err) {
    return next(err);
  }
}
