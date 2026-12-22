/**
 * Payment service - the Stripe webhook is the SOLE WRITER of payment
 * truth (R4, plan 9):
 *
 *  - signature-verified events only (controller verifies, service trusts);
 *  - four idempotency layers (plan 9.3): signature -> event-id claim on
 *    payments.stripeEventId -> one-way state guards on the order ->
 *    atomic conditional availableKg decrement (plan 9.2);
 *  - amounts always come from the Stripe session or the ORDER document,
 *    never from a browser (R2);
 *  - refunds only server-side in test mode, amount recomputed from the
 *    order, outbound idempotency key (plan 9.4).
 *
 * Also owns: display-only Checkout session lookup for the success page
 * (never mutates), own/admin payment lists.
 */
import mongoose from "mongoose";
import Payment, { PAYMENT_STATUSES } from "./model.js";
import Order from "../order/model.js";
import Batch from "../batch/model.js";
import ApiError from "../../utils/apiError.js";
import env from "../../config/env.js";
import {
  constructWebhookEvent,
  createRefund,
  retrieveCheckoutSession,
} from "../../config/stripe.js";
import { publicOrder } from "../order/service.js";
import { requireEnum, requireId } from "../../utils/validate.js";

/* ------------------------------------------------------------------ */
/* Shapes                                                              */
/* ------------------------------------------------------------------ */

/** Stable public shape for the client's payment history rows (plan 6.5). */
function publicPayment(doc) {
  if (!doc) return null;
  return {
    _id: String(doc._id),
    orderId: String(doc.orderId),
    batchId: String(doc.batchId),
    tranId: doc.tranId,
    sessionId: doc.sessionId,
    paymentIntentId: doc.paymentIntentId ?? "",
    amount: doc.amount,
    currency: doc.currency ?? "bdt",
    status: doc.status,
    paymentMethod: doc.paymentMethod ?? "card",
    refundStatus: doc.refundStatus ?? "none",
    stripeRefundId: doc.stripeRefundId ?? "",
    refundedAmount: doc.refundedAmount ?? 0,
    refundedAt: doc.refundedAt ?? null,
    buyerEmail: doc.buyerEmail,
    operatorEmail: doc.operatorEmail,
    cropName: doc.cropName ?? "",
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/** Stripe session -> payment row fields (server-side values only). */
function paymentFields(session, order) {
  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id ?? "";
  return {
    orderId: order._id,
    batchId: order.batchId,
    tranId: order.tranId,
    sessionId: session.id,
    paymentIntentId,
    amount: Number(session.amount_total) / 100, // poisha -> BDT
    currency: String(session.currency || env.STRIPE_CURRENCY).toLowerCase(),
    paymentMethod: session.payment_method_types?.[0] ?? "card",
    buyerEmail: order.buyerEmail,
    operatorEmail: order.operatorEmail,
    cropName: order.cropName,
  };
}

/* ------------------------------------------------------------------ */
/* Webhook                                                             */
/* ------------------------------------------------------------------ */

/** Verify the stripe-signature header; failure -> ApiError(400) (plan 9.3). */
export function parseWebhookEvent(rawBody, signature) {
  try {
    return constructWebhookEvent(rawBody, signature);
  } catch (err) {
    throw new ApiError(400, `Webhook signature verification failed: ${err.message}`);
  }
}

/** The order a signed session event points at (metadata.orderId). */
async function orderForSessionEvent(session) {
  const orderId = session?.metadata?.orderId;
  if (!orderId || !mongoose.isValidObjectId(orderId)) {
    console.error(`[payment] session event ${session?.id ?? "?"} has no valid metadata.orderId`);
    return null;
  }
  const order = await Order.findById(orderId).lean();
  if (!order) {
    console.error(`[payment] order ${orderId} not found for session ${session?.id}`);
    return null;
  }
  return order;
}

/**
 * Claim a row for this session + event. Upsert keyed by the unique
 * sessionId; a concurrent claim (11000) is treated as already processed.
 */
async function upsertPaymentRow(fields, stripeEventId, status) {
  try {
    await Payment.updateOne(
      { sessionId: fields.sessionId },
      { $set: { ...fields, status, stripeEventId } },
      { upsert: true }
    );
  } catch (err) {
    if (err?.code === 11000) {
      console.log(`[payment] payment row already claimed for session ${fields.sessionId}`);
    } else {
      throw err;
    }
  }
}

/**
 * checkout.session.completed - re-retrieve the session from Stripe, run
 * the four checks, atomically decrement stock, confirm the order and
 * write the VALID row (plan 9.1 steps 7-11, 9.2).
 */
async function handleCompleted(event) {
  const session = event.data.object ?? {};
  const order = await orderForSessionEvent(session);
  if (!order) return { handled: "completed", skipped: "order not found" };

  // Layer 2: event-id claim (duplicate delivery is normal).
  if (await Payment.exists({ stripeEventId: event.id })) {
    return { handled: "completed", skipped: "duplicate event" };
  }
  // Layer 3: state guard - an untouched order only.
  if (order.paymentStatus !== "unpaid") {
    return { handled: "completed", skipped: "order already processed" };
  }

  // Server-side truth: re-read the session (plan 9.1 step 7).
  let fresh;
  try {
    fresh = await retrieveCheckoutSession(session.id);
  } catch (err) {
    if (err?.statusCode === 404 || err?.statusCode === 400) {
      // Session is gone for good - log for manual review, stop retrying.
      console.error(`[payment] session ${session.id} not retrievable: ${err.message}`);
      return { handled: "completed", skipped: "session not retrievable" };
    }
    throw err; // transient -> 500 -> Stripe retries the event
  }

  // Plan 9.1 step 8: all four checks or NO confirmation (manual review).
  if (fresh.payment_status !== "paid") {
    console.error(`[payment] session ${fresh.id} not paid (${fresh.payment_status}) - ignored`);
    return { handled: "completed", skipped: "not paid" };
  }
  if (Number(fresh.amount_total) !== Math.round(order.totalAmount * 100)) {
    console.error(
      `[payment] amount mismatch for ${order.tranId}: session ${fresh.amount_total} vs order ${Math.round(order.totalAmount * 100)} - manual review`
    );
    return { handled: "completed", skipped: "amount mismatch" };
  }
  if (String(fresh.currency).toLowerCase() !== env.STRIPE_CURRENCY) {
    console.error(`[payment] currency mismatch for ${order.tranId}: ${fresh.currency} - manual review`);
    return { handled: "completed", skipped: "currency mismatch" };
  }
  if (String(fresh.metadata?.orderId) !== String(order._id)) {
    console.error(`[payment] metadata.orderId mismatch for session ${fresh.id} - manual review`);
    return { handled: "completed", skipped: "metadata mismatch" };
  }

  const fields = paymentFields(fresh, order);

  // Layer 4 (plan 9.2): ONE atomic conditional decrement - the single
  // source of truth; availableKg can never go below 0.
  const decremented = await Batch.findOneAndUpdate(
    { _id: order.batchId, status: "open", availableKg: { $gte: order.quantityKg } },
    { $inc: { availableKg: -order.quantityKg } },
    { new: true }
  );

  if (decremented) {
    const upd = await Order.updateOne(
      { _id: order._id, status: "pending", paymentStatus: "unpaid" },
      { $set: { status: "confirmed", paymentStatus: "paid" } }
    );
    if (upd.modifiedCount === 0) {
      console.error(`[payment] order ${order.tranId} not confirmed after decrement - manual review`);
    }
    await upsertPaymentRow(fields, event.id, "VALID");
    return { handled: "confirmed" };
  }

  // Oversell loser (plan 9.2): cancel + refund_pending, keep the VALID
  // row so the admin can refund it (9.4).
  await Order.updateOne(
    { _id: order._id, paymentStatus: "unpaid" },
    { $set: { status: "cancelled", paymentStatus: "refund_pending" } }
  );
  await upsertPaymentRow(fields, event.id, "VALID");
  console.warn(`[payment] oversell loser ${order.tranId} - refund pending`);
  return { handled: "refund_pending" };
}

/** checkout.session.async_payment_failed -> FAILED row + order failed. */
async function handleAsyncFailed(event) {
  const session = event.data.object ?? {};
  const order = await orderForSessionEvent(session);
  if (!order) return { handled: "async_payment_failed", skipped: "order not found" };
  if (await Payment.exists({ stripeEventId: event.id })) {
    return { handled: "async_payment_failed", skipped: "duplicate event" };
  }
  if (order.paymentStatus !== "unpaid") {
    return { handled: "async_payment_failed", skipped: "order already processed" };
  }

  await Order.updateOne(
    { _id: order._id, paymentStatus: "unpaid" },
    { $set: { status: "failed" } }
  );
  await upsertPaymentRow(paymentFields(session, order), event.id, "FAILED");
  return { handled: "async_payment_failed" };
}

/** checkout.session.expired -> CANCELLED row + order failed (plan 9.1). */
async function handleExpired(event) {
  const session = event.data.object ?? {};
  const order = await orderForSessionEvent(session);
  if (!order) return { handled: "expired", skipped: "order not found" };
  if (await Payment.exists({ stripeEventId: event.id })) {
    return { handled: "expired", skipped: "duplicate event" };
  }
  if (order.paymentStatus !== "unpaid" || order.status !== "pending") {
    return { handled: "expired", skipped: "order already processed" };
  }

  await Order.updateOne(
    { _id: order._id, status: "pending", paymentStatus: "unpaid" },
    { $set: { status: "failed" } }
  );
  await upsertPaymentRow(paymentFields(session, order), event.id, "CANCELLED");
  return { handled: "expired" };
}

/** charge.refunded -> refund completion (plan 9.4). */
async function handleRefunded(event) {
  const charge = event.data.object ?? {};
  const paymentIntentId =
    typeof charge.payment_intent === "string"
      ? charge.payment_intent
      : charge.payment_intent?.id;
  if (!paymentIntentId) {
    console.error(`[payment] charge ${charge.id ?? "?"} has no payment_intent - ignored`);
    return { handled: "charge_refunded", skipped: "no payment_intent" };
  }

  const payment = await Payment.findOne({ paymentIntentId })
    .sort({ createdAt: -1 })
    .lean();
  if (!payment) {
    console.error(`[payment] no payment row for payment_intent ${paymentIntentId} - ignored`);
    return { handled: "charge_refunded", skipped: "payment not found" };
  }
  // Idempotency: replay of THIS event, or refund already completed.
  if (payment.stripeEventId === event.id) {
    return { handled: "charge_refunded", skipped: "duplicate event" };
  }
  if (payment.refundStatus === "succeeded") {
    return { handled: "charge_refunded", skipped: "already refunded" };
  }

  const refund =
    charge.refunds?.data?.find((r) => r.id === payment.stripeRefundId) ??
    charge.refunds?.data?.[0];
  const refundedAmount = Number(refund?.amount ?? charge.amount_refunded ?? 0) / 100;

  const upd = await Payment.updateOne(
    { _id: payment._id, refundStatus: { $ne: "succeeded" } },
    {
      $set: {
        refundStatus: "succeeded",
        refundedAmount,
        refundedAt: new Date(),
        stripeRefundId: refund?.id || payment.stripeRefundId,
        stripeEventId: event.id, // claim the refund event too (9.3/9.4)
      },
    }
  );
  if (upd.modifiedCount === 0) {
    return { handled: "charge_refunded", skipped: "already refunded" };
  }

  await Order.updateOne(
    { _id: payment.orderId, paymentStatus: "refund_pending" },
    { $set: { paymentStatus: "refunded" } } // final (9.4)
  );
  return { handled: "charge_refunded" };
}

/**
 * Signature-verified event dispatch. Returns quickly with 200 for every
 * processed / ignored event; unexpected errors propagate so the route
 * answers 500 and Stripe retries (transient DB issues recover).
 */
export async function handleWebhookEvent(event) {
  switch (event.type) {
    case "checkout.session.completed":
      return handleCompleted(event);
    case "checkout.session.async_payment_failed":
      return handleAsyncFailed(event);
    case "checkout.session.expired":
      return handleExpired(event);
    case "charge.refunded":
      return handleRefunded(event);
    default:
      console.log(`[payment] ignoring unhandled event type "${event.type}"`);
      return { handled: "ignored" };
  }
}

/* ------------------------------------------------------------------ */
/* Display-only session lookup (success page)                          */
/* ------------------------------------------------------------------ */

/**
 * GET /payment/session?session_id= - re-reads Stripe, NEVER writes
 * (only the webhook mutates, plan 9.1 step 12). Ownership: the session's
 * order must belong to the caller.
 */
export async function getCheckoutSessionForUser(user, sessionId) {
  if (typeof sessionId !== "string" || !sessionId.trim()) {
    throw new ApiError(400, "session_id is required");
  }

  let session;
  try {
    session = await retrieveCheckoutSession(sessionId.trim());
  } catch (err) {
    // Stripe uses resource_missing when the Checkout Session does not exist.
    const stripeCode = err?.code ?? err?.raw?.code;
    const stripeStatus = err?.statusCode ?? err?.status;

    if (
      stripeStatus === 404 ||
      stripeCode === "resource_missing"
    ) {
      throw new ApiError(404, "Checkout session not found");
    }

    // Log diagnostic information without exposing API credentials.
    console.error("[payment] Stripe session retrieval failed:", {
      type: err?.type,
      code: stripeCode,
      statusCode: stripeStatus,
      requestId: err?.requestId,
      message: err?.message,
    });

    throw new ApiError(502, "Could not reach the payment provider");
  }

  const order = await orderForSessionEvent(session);
  if (!order || order.buyerEmail !== user.email) {
    // Existence of another user's session is never leaked.
    throw new ApiError(404, "Checkout session not found");
  }

  return {
    session: {
      id: session.id,
      status: session.status ?? "",
      payment_status: session.payment_status ?? "",
      amount_total: Number(session.amount_total) || 0,
      currency: String(session.currency || "").toLowerCase(),
      metadata: session.metadata ?? {},
    },
    order: publicOrder(order),
  };
}

/* ------------------------------------------------------------------ */
/* Admin refund (plan 9.4)                                             */
/* ------------------------------------------------------------------ */

/**
 * POST /payment/refunds { orderId } - admin only (route enforces).
 * Amount is recomputed from the ORDER document; outbound idempotency key
 * makes retries safe. Completion arrives via the charge.refunded webhook.
 */
export async function refundOrder(orderId) {
  requireId(orderId, "orderId");

  const order = await Order.findById(orderId).lean();
  if (!order) throw new ApiError(404, "Order not found");
  if (order.paymentStatus !== "refund_pending") {
    throw new ApiError(400, "Only orders with paymentStatus refund_pending can be refunded");
  }

  const payment = await Payment.findOne({ orderId: order._id, status: "VALID" })
    .sort({ createdAt: -1 })
    .lean();
  if (!payment) throw new ApiError(400, "No verified payment found for this order");
  if (!payment.paymentIntentId) {
    throw new ApiError(400, "This payment has no payment intent to refund");
  }
  if (payment.refundStatus !== "none" && payment.refundStatus !== "failed") {
    throw new ApiError(409, "A refund is already in progress for this order");
  }

  let refund;
  try {
    refund = await createRefund({
      paymentIntentId: payment.paymentIntentId,
      amountBdt: order.totalAmount, // from the ORDER document only (9.4)
      orderId: order._id,
      idempotencyKey: `refund_${order._id}`, // outbound idempotency (9.3)
    });
  } catch (err) {
    await markRefundFailed(payment._id);
    console.error(`[payment] refund for ${order.tranId} failed: ${err.message}`);
    throw new ApiError(502, "Refund could not be created - please retry");
  }

  if (refund?.status === "failed") {
    await markRefundFailed(payment._id);
    throw new ApiError(502, "Refund was declined - please retry");
  }

  const updated = await Payment.findOneAndUpdate(
    { _id: payment._id, refundStatus: { $in: ["none", "failed"] } },
    { $set: { refundStatus: "pending", stripeRefundId: refund?.id ?? "" } },
    { new: true }
  ).lean();
  if (!updated) {
    throw new ApiError(409, "A refund is already in progress for this order");
  }
  return publicPayment(updated);
}

async function markRefundFailed(paymentId) {
  await Payment.updateOne(
    { _id: paymentId, refundStatus: { $in: ["none", "failed"] } },
    { $set: { refundStatus: "failed" } }
  );
}

/* ------------------------------------------------------------------ */
/* Payment lists                                                       */
/* ------------------------------------------------------------------ */

function statusFilter(status) {
  if (status === undefined || status === "" || status === "all") return null;
  requireEnum(status, PAYMENT_STATUSES, "status");
  return status;
}

/** GET /payments/my - own history (ownership by JWT email). */
export async function listMyPayments(user, { status } = {}) {
  const filter = { buyerEmail: user.email };
  const s = statusFilter(status);
  if (s) filter.status = s;

  const docs = await Payment.find(filter).sort({ createdAt: -1 }).limit(500).lean();
  return { payments: docs.map(publicPayment), total: docs.length };
}


/** GET /admin/payments?status= - all transactions + valid revenue. */
export async function listAdminPayments({ status } = {}) {
  const filter = {};
  const s = statusFilter(status);
  if (s) filter.status = s;

  const [docs, total, revenueAgg] = await Promise.all([
    Payment.find(filter).sort({ createdAt: -1 }).limit(500).lean(),
    Payment.countDocuments(filter),
    // Refunded money is excluded from valid revenue.
    Payment.aggregate([
      { $match: { status: "VALID", refundStatus: { $ne: "succeeded" } } },
      { $group: { _id: null, revenue: { $sum: "$amount" } } },
    ]),
  ]);

  const payments = await Promise.all(
    docs.map(async (payment) => {
      const order = await Order.findById(payment.orderId)
        .select("paymentStatus")
        .lean();

      return {
        ...publicPayment(payment),
        orderPaymentStatus: order?.paymentStatus ?? "unknown",
      };
    })
  );

  return {
    payments,
    total,
    revenue: revenueAgg[0]?.revenue ?? 0,
  };
}
