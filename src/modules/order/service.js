/**
 * Order service - buyer pre-orders (plan 6.4 + 9.1).
 *
 * Rules enforced here:
 *  - R2: totalAmount is ALWAYS recomputed from the batch document
 *    (quantityKg x pricePerKg + deliveryCharge) - never from the body;
 *  - batch must be open, harvest date not passed, whole kg,
 *    minOrderKg <= quantityKg <= availableKg;
 *  - buyer identity (name/email) comes from the verified JWT, never the
 *    body (R3);
 *  - the Stripe Checkout Session is created SERVER-SIDE with amounts and
 *    metadata taken from the order document only; a failed session marks
 *    the order 'failed' so it can never confirm (R4).
 */
import Order, { ORDER_STATUSES } from "./model.js";
import Batch from "../batch/model.js";
import ApiError from "../../utils/apiError.js";
import generateTranId from "../../utils/tranId.js";
import { isDistrict } from "../../utils/districts.js";
import { createCheckoutSession } from "../../config/stripe.js";
import { requireId, requireNumber, requireString } from "../../utils/validate.js";

/** Start of today in UTC - orders close once the harvest date has passed. */
function startOfTodayUTC() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/** Stable public shape for the client's Order type. */
export function publicOrder(doc) {
  if (!doc) return null;
  return {
    _id: String(doc._id),
    batchId: String(doc.batchId),
    batchTitle: doc.batchTitle,
    cropName: doc.cropName,
    image: doc.image ?? "",
    harvestDate: doc.harvestDate,
    operatorEmail: doc.operatorEmail,
    farmName: doc.farmName ?? "",
    buyerName: doc.buyerName ?? "",
    buyerEmail: doc.buyerEmail,
    buyerPhone: doc.buyerPhone ?? "",
    deliveryAddress: doc.deliveryAddress ?? "",
    deliveryDistrict: doc.deliveryDistrict ?? "",
    quantityKg: doc.quantityKg,
    pricePerKg: doc.pricePerKg,
    deliveryCharge: doc.deliveryCharge ?? 0,
    totalAmount: doc.totalAmount,
    status: doc.status,
    paymentStatus: doc.paymentStatus,
    tranId: doc.tranId,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/**
 * POST /orders - create a pending/unpaid order and its Checkout Session.
 * Request: { batchId, quantityKg, phone, district, address } (plan 9.1).
 * Response: { url, order } - the client redirects to Stripe's hosted page.
 */
export async function createOrder(actor, body) {
  const batchId = requireId(body?.batchId, "batchId");
  const quantityKg = requireNumber(body, "quantityKg", { min: 1, int: true });
  const phone = requireString(body, "phone", { max: 20 });
  const district = requireString(body, "district", { max: 40 });
  if (!isDistrict(district)) {
    throw new ApiError(400, "District must be one of the 64 districts of Bangladesh");
  }
  const address = requireString(body, "address", { min: 5, max: 300 });

  const batch = await Batch.findById(batchId).lean();
  if (!batch) throw new ApiError(404, "Batch not found");
  if (batch.status !== "open") {
    throw new ApiError(409, "This batch is not open for orders");
  }
  if (batch.harvestDate < startOfTodayUTC()) {
    throw new ApiError(400, "The harvest date for this batch has passed");
  }
  if (quantityKg < batch.minOrderKg) {
    throw new ApiError(400, `Minimum order for this batch is ${batch.minOrderKg} kg`);
  }
  if (quantityKg > batch.availableKg) {
    throw new ApiError(400, `Only ${batch.availableKg} kg is still available`);
  }

  // R2 - server math from the BATCH document, never the request body.
  const deliveryCharge = batch.deliveryCharge ?? 0;
  const totalAmount = quantityKg * batch.pricePerKg + deliveryCharge;

  const order = await Order.create({
    batchId: batch._id,
    // Denormalized copies from the batch (plan 6.4).
    batchTitle: batch.title,
    cropName: batch.cropName,
    image: batch.image ?? "",
    harvestDate: batch.harvestDate,
    operatorEmail: batch.operatorEmail,
    farmName: batch.farmName ?? "",
    // From the logged-in user (token), never from the body (R3).
    buyerName: actor.name ?? "",
    buyerEmail: actor.email,
    // From the order form.
    buyerPhone: phone,
    deliveryAddress: address,
    deliveryDistrict: district,
    quantityKg,
    pricePerKg: batch.pricePerKg,
    deliveryCharge,
    totalAmount,
    status: "pending",
    paymentStatus: "unpaid",
    tranId: generateTranId(), // unique index backs this up
  });

  // Step 5 of plan 9.1: create the Checkout Session server-side. Amount and
  // metadata come from the ORDER document we just saved - never re-entered.
  try {
    const session = await createCheckoutSession({ order });
    if (!session?.url) {
      throw new Error("Stripe returned no checkout url");
    }
    return { url: session.url, order: publicOrder(order.toObject()) };
  } catch (err) {
    // Session could not be created: freeze the order as failed so it can
    // never be confirmed by a later webhook; the buyer retries with a
    // fresh order (their /payment/fail page covers this case, plan 9.1).
    await Order.updateOne(
      { _id: order._id, status: "pending" },
      { $set: { status: "failed" } }
    );
    console.error(`[orders] checkout session creation failed for ${order.tranId}: ${err.message}`);
    throw new ApiError(502, "Could not start checkout - please try again later");
  }
}

/** GET /orders/my?status= - the caller's own orders (ownership by JWT email). */
export async function listMyOrders(actor, { status } = {}) {
  const filter = { buyerEmail: actor.email };
  if (status !== undefined && status !== "" && status !== "all") {
    if (!ORDER_STATUSES.includes(status)) {
      throw new ApiError(400, `status must be one of: ${ORDER_STATUSES.join(", ")}`);
    }
    filter.status = status;
  }

  const docs = await Order.find(filter).sort({ createdAt: -1 }).limit(500).lean();
  return { orders: docs.map(publicOrder), total: docs.length };
}

/**
 * GET /orders/:id - a single order for the payment success page.
 * Ownership is part of the query itself: another user's id simply does
 * not match (404 - existence is never leaked).
 */
export async function getOrder(actor, id) {
  requireId(id, "orderId");
  const doc = await Order.findOne({ _id: id, buyerEmail: actor.email }).lean();
  if (!doc) throw new ApiError(404, "Order not found");
  return publicOrder(doc);
}
