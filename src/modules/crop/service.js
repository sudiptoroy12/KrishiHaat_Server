/**
 * Crop service - admin master-data rules (plan 6.2):
 *  - unique name (pre-checked for a friendly message, index for races);
 *  - category must be one of the 6 client categories;
 *  - delete only when no batch references the crop - otherwise 409 and the
 *    admin deactivates instead.
 */
import Crop, { CROP_CATEGORIES } from "./model.js";
import Batch from "../batch/model.js";
import ApiError from "../../utils/apiError.js";
import {
  optionalString,
  requireEnum,
  requireId,
  requireString,
} from "../../utils/validate.js";

/** Public projection - stable shape for the client's Crop type. */
function publicCrop(doc) {
  if (!doc) return null;
  return {
    _id: String(doc._id),
    name: doc.name,
    category: doc.category,
    image: doc.image ?? "",
    season: doc.season ?? "",
    description: doc.description ?? "",
    isActive: Boolean(doc.isActive),
    createdAt: doc.createdAt,
  };
}

/**
 * GET /crops - public.
 * `?active=true|false` filters; absent returns everything (the admin table
 * uses the same endpoint). Sorted alphabetically for dropdowns.
 */
export async function listCrops({ active } = {}) {
  const filter = {};
  if (active !== undefined && active !== "") {
    if (active !== "true" && active !== "false") {
      throw new ApiError(400, "active must be true or false");
    }
    filter.isActive = active === "true";
  }
  const docs = await Crop.find(filter).sort({ name: 1 }).lean();
  return docs.map(publicCrop);
}

/** POST /crops - admin creates master data. */
export async function createCrop(body) {
  const name = requireString(body, "name", { min: 2, max: 100 });
  const category = requireEnum(body?.category, CROP_CATEGORIES, "category");
  const image = optionalString(body, "image", { max: 2000 });
  const season = optionalString(body, "season", { max: 100 });
  const description = optionalString(body, "description", { max: 1000 });

  const existing = await Crop.findOne({ name }).lean();
  if (existing) {
    throw new ApiError(409, `A crop named "${name}" already exists`);
  }

  const doc = await Crop.create({
    name,
    category,
    image: image ?? "",
    season: season ?? "",
    description: description ?? "",
    isActive: true,
  });
  return publicCrop(doc.toObject());
}

/** PATCH /crops/:id - admin updates fields or toggles isActive. */
export async function updateCrop(id, body) {
  requireId(id, "cropId");

  const updates = {};

  const name = optionalString(body, "name", { min: 2, max: 100 });
  if (name !== undefined) {
    const clash = await Crop.findOne({ name, _id: { $ne: id } }).lean();
    if (clash) throw new ApiError(409, `A crop named "${name}" already exists`);
    updates.name = name;
  }

  const category = optionalString(body, "category", { max: 50 });
  if (category !== undefined) {
    requireEnum(category, CROP_CATEGORIES, "category");
    updates.category = category;
  }

  const image = optionalString(body, "image", { max: 2000 });
  if (image !== undefined) updates.image = image;

  const season = optionalString(body, "season", { max: 100 });
  if (season !== undefined) updates.season = season;

  const description = optionalString(body, "description", { max: 1000 });
  if (description !== undefined) updates.description = description;

  if (body?.isActive !== undefined) {
    if (body.isActive !== true && body.isActive !== false && body.isActive !== "true" && body.isActive !== "false") {
      throw new ApiError(400, "isActive must be true or false");
    }
    updates.isActive = body.isActive === true || body.isActive === "true";
  }

  if (Object.keys(updates).length === 0) {
    throw new ApiError(400, "No valid fields to update");
  }

  const doc = await Crop.findByIdAndUpdate(id, { $set: updates }, { new: true }).lean();
  if (!doc) throw new ApiError(404, "Crop not found");
  return publicCrop(doc);
}

/** DELETE /crops/:id - admin; refused while any batch references it. */
export async function deleteCrop(id) {
  requireId(id, "cropId");

  const crop = await Crop.findById(id).lean();
  if (!crop) throw new ApiError(404, "Crop not found");

  const usedBy = await Batch.countDocuments({ cropId: crop._id });
  if (usedBy > 0) {
    throw new ApiError(
      409,
      `Crop is used by ${usedBy} batch${usedBy > 1 ? "es" : ""} - deactivate it instead of deleting`
    );
  }

  await Crop.deleteOne({ _id: crop._id });
  return { _id: String(crop._id), deleted: true };
}
