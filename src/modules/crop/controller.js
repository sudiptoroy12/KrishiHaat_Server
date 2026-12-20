/**
 * Crop controllers - thin: parse params/body, call the service, respond.
 */
import { created, ok } from "../../utils/respond.js";
import * as cropService from "./service.js";

/** GET /api/crops?active= */
export async function list(req, res, next) {
  try {
    const crops = await cropService.listCrops({ active: req.query.active });
    return ok(res, { crops, total: crops.length });
  } catch (err) {
    return next(err);
  }
}

/** POST /api/crops (admin) */
export async function create(req, res, next) {
  try {
    const crop = await cropService.createCrop(req.body ?? {});
    return created(res, { crop });
  } catch (err) {
    return next(err);
  }
}

/** PATCH /api/crops/:id (admin) */
export async function update(req, res, next) {
  try {
    const crop = await cropService.updateCrop(req.params.id, req.body ?? {});
    return ok(res, { crop });
  } catch (err) {
    return next(err);
  }
}

/** DELETE /api/crops/:id (admin) */
export async function remove(req, res, next) {
  try {
    const result = await cropService.deleteCrop(req.params.id);
    return ok(res, result);
  } catch (err) {
    return next(err);
  }
}
