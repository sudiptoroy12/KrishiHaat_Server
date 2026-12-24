/**
 * Batch service - operator rules (plan 6.3 + 9.5) and the public list
 * (Challenges 1 & 3: search/filter/sort/pagination, server side).
 *
 * Ownership rule (plan 7.4): every mutation filters by the email from the
 * verified JWT (actor.email) - never by anything the client sends.
 */
import Batch, { BATCH_STATUSES } from "./model.js";
import Order from "../order/model.js";
import Crop, { CROP_CATEGORIES } from "../crop/model.js";
import ApiError from "../../utils/apiError.js";
import { isDistrict } from "../../utils/districts.js";
import {
  optionalString,
  requireDate,
  requireEnum,
  requireId,
  requireNumber,
  requireString,
} from "../../utils/validate.js";

/** Allowed sorts - mirrors client/src/lib/categories.ts SORT_OPTIONS. */
const SORTS = {
  latest: { createdAt: -1 },
  "harvest-asc": { harvestDate: 1 },
  "price-asc": { pricePerKg: 1 },
  "price-desc": { pricePerKg: -1 },
};

/** Order statuses that represent a live, paid commitment. */
const ACTIVE_ORDER_STATUSES = ["confirmed", "dispatched", "delivered"];

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Start of today in UTC - the same boundary the order rule uses. */
function startOfTodayUTC() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/** Stable public shape for the client's Batch type. */
function publicBatch(doc) {
  if (!doc) return null;
  return {
    _id: String(doc._id),
    cropId: String(doc.cropId),
    cropName: doc.cropName,
    category: doc.category,
    title: doc.title,
    description: doc.description ?? "",
    image: doc.image ?? "",
    district: doc.district,
    harvestDate: doc.harvestDate,
    totalKg: doc.totalKg,
    availableKg: doc.availableKg,
    pricePerKg: doc.pricePerKg,
    minOrderKg: doc.minOrderKg,
    deliveryCharge: doc.deliveryCharge ?? 0,
    status: doc.status,
    operatorName: doc.operatorName ?? "",
    operatorEmail: doc.operatorEmail,
    farmName: doc.farmName ?? "",
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/** Buyer-list row for GET /batches/:id/orders (batch-scoped view). */
function buyerRow(doc) {
  return {
    _id: String(doc._id),
    tranId: doc.tranId,
    buyerName: doc.buyerName ?? "",
    buyerEmail: doc.buyerEmail,
    buyerPhone: doc.buyerPhone ?? "",
    deliveryDistrict: doc.deliveryDistrict ?? "",
    deliveryAddress: doc.deliveryAddress ?? "",
    quantityKg: doc.quantityKg,
    totalAmount: doc.totalAmount,
    status: doc.status,
    paymentStatus: doc.paymentStatus,
    createdAt: doc.createdAt,
  };
}

/**
 * GET /batches - public (default status=open, status=all opts out).
 * GET /batches/mine - operator's own batches (all statuses by default).
 * GET /admin/batches - admin's read-only list (all statuses by default).
 *
 * Challenges 1 + 3: ?search=&category=&district=&sort=&page=&limit=&status=
 * -> { batches, total, page, totalPages }
 */
export async function listBatches({
  search,
  category,
  district,
  sort,
  page,
  limit,
  status,
  operatorEmail,
  defaultStatus,
} = {}) {
  const filter = {};
  if (operatorEmail) filter.operatorEmail = operatorEmail;

  if (status !== undefined && status !== "") {
    if (status !== "all") requireEnum(status, BATCH_STATUSES, "status");
    if (status !== "all") filter.status = status;
  } else if (defaultStatus) {
    filter.status = defaultStatus;
  }

  if (category !== undefined && category !== "") {
    requireEnum(category, CROP_CATEGORIES, "category");
    filter.category = category;
  }

  if (district !== undefined && district !== "") {
    if (!isDistrict(district)) {
      throw new ApiError(400, "District must be one of the 64 districts of Bangladesh");
    }
    filter.district = district;
  }

  if (search !== undefined && String(search).trim() !== "") {
    const rx = { $regex: escapeRegex(String(search).trim()), $options: "i" };
    filter.$or = [{ title: rx }, { cropName: rx }];
  }

  let sortSpec = SORTS.latest;
  if (sort !== undefined && sort !== "") {
    if (!SORTS[sort]) {
      throw new ApiError(400, "sort must be one of: latest, harvest-asc, price-asc, price-desc");
    }
    sortSpec = SORTS[sort];
  }

  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.min(50, Math.max(1, Number(limit) || 9));
  const skip = (pageNum - 1) * limitNum;

  const [docs, total] = await Promise.all([
    Batch.find(filter).sort(sortSpec).skip(skip).limit(limitNum).lean(),
    Batch.countDocuments(filter),
  ]);

  return {
    batches: docs.map(publicBatch),
    total,
    page: pageNum,
    totalPages: Math.ceil(total / limitNum),
  };
}

/** GET /batches/:id - public details (404 drives the Not Found page). */
export async function getBatch(id) {
  requireId(id, "batchId");
  const doc = await Batch.findById(id).lean();
  if (!doc) throw new ApiError(404, "Batch not found");
  return publicBatch(doc);
}

/** Shared guard: batch exists + caller owns it. */
async function loadOwnedBatch(id, actor) {
  requireId(id, "batchId");
  const batch = await Batch.findById(id).lean();
  if (!batch) throw new ApiError(404, "Batch not found");
  if (batch.operatorEmail !== actor.email) {
    throw new ApiError(403, "You can only manage your own batches");
  }
  return batch;
}

/** POST /batches - verified operator (requireVerified runs in the route). */
export async function createBatch(actor, body) {
  const cropId = requireId(body?.cropId, "cropId");
  const crop = await Crop.findById(cropId).lean();
  if (!crop) throw new ApiError(404, "Crop not found");
  if (!crop.isActive) {
    throw new ApiError(400, "This crop is inactive and cannot be used for new batches");
  }

  const title = requireString(body, "title", { min: 3, max: 150 });
  const description = optionalString(body, "description", { max: 2000 }) ?? "";
  const bodyImage = optionalString(body, "image", { max: 2000 });
  if (bodyImage !== undefined && !/^https?:\/\//.test(bodyImage)) {
    // Uploads go through POST /api/uploads/image (ImgBB); only the
    // returned http(s) URL may be stored on a batch. The crop fallback
    // below is exempt - crops may legitimately hold local /images paths.
    throw new ApiError(400, "Image must be an http(s) URL");
  }
  const image = bodyImage ?? crop.image ?? "";

  const district = requireString(body, "district", { max: 40 });
  if (!isDistrict(district)) {
    throw new ApiError(400, "District must be one of the 64 districts of Bangladesh");
  }

  const harvestDate = requireDate(body?.harvestDate, "harvestDate");
  if (harvestDate < startOfTodayUTC()) {
    throw new ApiError(400, "Harvest date cannot be in the past");
  }

  const totalKg = requireNumber(body, "totalKg", { min: 1, int: true });
  const pricePerKg = requireNumber(body, "pricePerKg", { min: 1 });
  const minOrderKg = requireNumber(body, "minOrderKg", { min: 1, int: true });
  if (minOrderKg > totalKg) {
    throw new ApiError(400, "minOrderKg cannot be lower than totalKg");
  }
  const deliveryCharge =
    body?.deliveryCharge === undefined || body?.deliveryCharge === ""
      ? 0
      : requireNumber(body, "deliveryCharge", { min: 0 });

  const doc = await Batch.create({
    cropId: crop._id,
    cropName: crop.name,
    category: crop.category,
    title,
    description,
    image,
    district,
    harvestDate,
    totalKg,
    availableKg: totalKg, // plan 6.3: starts at totalKg
    pricePerKg,
    minOrderKg,
    deliveryCharge,
    status: "open",
    // Copied from the verified session user - NEVER from the body (R3).
    operatorName: actor.name ?? "",
    operatorEmail: actor.email,
    farmName: actor.farmName ?? "",
  });

  return publicBatch(doc.toObject());
}

/** PATCH /batches/:id - owner operator, only while open (plan 6.3). */
export async function updateBatch(actor, id, body) {
  const batch = await loadOwnedBatch(id, actor);

  if (batch.status !== "open") {
    throw new ApiError(409, "Batches can only be edited while they are open");
  }

  const updates = {};

  const title = optionalString(body, "title", { min: 3, max: 150 });
  if (title !== undefined) updates.title = title;

  const description = optionalString(body, "description", { max: 2000 });
  if (description !== undefined) updates.description = description;

  const image = optionalString(body, "image", { max: 2000 });
  if (image !== undefined) {
    if (image && !/^https?:\/\//.test(image)) {
      throw new ApiError(400, "Image must be an http(s) URL");
    }
    updates.image = image;
  }

  const district = optionalString(body, "district", { max: 40 });
  if (district !== undefined) {
    if (!isDistrict(district)) {
      throw new ApiError(400, "District must be one of the 64 districts of Bangladesh");
    }
    updates.district = district;
  }

  const harvestDate = body?.harvestDate !== undefined ? requireDate(body.harvestDate, "harvestDate") : undefined;
  if (harvestDate !== undefined) {
    if (harvestDate < startOfTodayUTC()) {
      throw new ApiError(400, "Harvest date cannot be in the past");
    }
    updates.harvestDate = harvestDate;
  }

  // totalKg may never drop below what is already sold (plan 6.3).
  const sold = batch.totalKg - batch.availableKg;
  const totalKg = body?.totalKg !== undefined && body?.totalKg !== ""
    ? requireNumber(body, "totalKg", { min: 1, int: true })
    : undefined;
  if (totalKg !== undefined) {
    if (totalKg < sold) {
      throw new ApiError(400, `totalKg cannot be lower than the ${sold} kg already sold`);
    }
    updates.totalKg = totalKg;
    updates.availableKg = totalKg - sold; // keep sold kg intact
  }

  const pricePerKg = body?.pricePerKg !== undefined && body?.pricePerKg !== ""
    ? requireNumber(body, "pricePerKg", { min: 1 })
    : undefined;
  if (pricePerKg !== undefined) updates.pricePerKg = pricePerKg;

  const minOrderKg = body?.minOrderKg !== undefined && body?.minOrderKg !== ""
    ? requireNumber(body, "minOrderKg", { min: 1, int: true })
    : undefined;
  if (minOrderKg !== undefined) {
    const effectiveTotal = updates.totalKg ?? batch.totalKg;
    if (minOrderKg > effectiveTotal) {
      throw new ApiError(400, "minOrderKg cannot be lower than totalKg");
    }
    updates.minOrderKg = minOrderKg;
  }

  const deliveryCharge = body?.deliveryCharge !== undefined && body?.deliveryCharge !== ""
    ? requireNumber(body, "deliveryCharge", { min: 0 })
    : undefined;
  if (deliveryCharge !== undefined) updates.deliveryCharge = deliveryCharge;

  // Optional crop swap - revalidate and refresh the denormalized copies.
  if (body?.cropId !== undefined) {
    const cropId = requireId(body.cropId, "cropId");
    const crop = await Crop.findById(cropId).lean();
    if (!crop) throw new ApiError(404, "Crop not found");
    if (!crop.isActive) {
      throw new ApiError(400, "This crop is inactive and cannot be used for new batches");
    }
    updates.cropId = crop._id;
    updates.cropName = crop.name;
    updates.category = crop.category;
  }

  if (Object.keys(updates).length === 0) {
    throw new ApiError(400, "No valid fields to update");
  }

  const updated = await Batch.findOneAndUpdate(
    { _id: batch._id, status: "open" }, // re-check the edit window atomically
    { $set: updates },
    { new: true }
  ).lean();
  if (!updated) {
    throw new ApiError(409, "Batches can only be edited while they are open");
  }
  return publicBatch(updated);
}

/** DELETE /batches/:id - owner operator, only with no active orders. */
export async function deleteBatch(actor, id) {
  const batch = await loadOwnedBatch(id, actor);

  const activeOrders = await Order.countDocuments({
    batchId: batch._id,
    status: { $in: ACTIVE_ORDER_STATUSES },
  });
  if (activeOrders > 0) {
    throw new ApiError(
      409,
      `Batch has ${activeOrders} active order${activeOrders > 1 ? "s" : ""} - cancel it instead of deleting`
    );
  }

  await Batch.deleteOne({ _id: batch._id });
  return { _id: String(batch._id), deleted: true };
}

/**
 * PATCH /batches/:id/status - owner operator (plan 9.5):
 * (a) validate the transition, (b) update the batch atomically,
 * (c) sync that batch's orders. Anything else -> 400.
 */
const TRANSITIONS = {
  open: ["dispatched", "cancelled"],
  dispatched: ["delivered"],
  delivered: [],
  cancelled: [],
};

export async function changeBatchStatus(actor, id, to) {
  requireEnum(to, BATCH_STATUSES, "status");
  const batch = await loadOwnedBatch(id, actor);

  const from = batch.status;
  if (!TRANSITIONS[from].includes(to)) {
    throw new ApiError(400, `Cannot change batch status from "${from}" to "${to}"`);
  }

  // (b) atomic conditional update - a concurrent transition loses cleanly.
  const updated = await Batch.findOneAndUpdate(
    { _id: batch._id, status: from },
    { $set: { status: to } },
    { new: true }
  ).lean();
  if (!updated) {
    throw new ApiError(409, "Batch status changed - reload and try again");
  }

  // (c) order sync (only the transitions that affect orders).
  if (to === "dispatched") {
    await Order.updateMany(
      { batchId: batch._id, status: "confirmed" },
      { $set: { status: "dispatched" } }
    );
  } else if (to === "cancelled") {
    await Order.updateMany(
      { batchId: batch._id, status: "confirmed" },
      { $set: { status: "cancelled" } }
    );
    // Paid confirmed orders enter the refund flow (plan 9.5 / 9.4).
    await Order.updateMany(
      { batchId: batch._id, status: "cancelled", paymentStatus: "paid" },
      { $set: { paymentStatus: "refund_pending" } }
    );
  } else if (to === "delivered") {
    await Order.updateMany(
      { batchId: batch._id, status: "dispatched" },
      { $set: { status: "delivered" } }
    );
  }

  return publicBatch(updated);
}

/** GET /batches/:id/orders - owner operator: buyer list + summary. */
export async function getBatchOrders(actor, id) {
  const batch = await loadOwnedBatch(id, actor);

  const orders = await Order.find({ batchId: batch._id })
    .sort({ createdAt: -1 })
    .lean();

  const kgSold = batch.totalKg - batch.availableKg;
  const revenue = orders
    .filter((o) => ACTIVE_ORDER_STATUSES.includes(o.status))
    .reduce((sum, o) => sum + (o.totalAmount || 0), 0);

  return {
    batch: publicBatch(batch),
    orders: orders.map(buyerRow),
    summary: {
      totalOrders: orders.length,
      kgSold,
      kgLeft: batch.availableKg,
      revenue,
    },
  };
}
