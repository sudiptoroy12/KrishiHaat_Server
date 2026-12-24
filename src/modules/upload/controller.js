/**
 * Upload controllers - thin: parse input, call the service, shape the response.
 */
import { ok } from "../../utils/respond.js";
import * as uploadService from "./service.js";

/** POST /api/uploads/image - body { image } -> { success, url } */
export async function uploadImage(req, res, next) {
  try {
    const { url } = await uploadService.uploadImage(req.body ?? {});
    return ok(res, { url });
  } catch (err) {
    return next(err);
  }
}
