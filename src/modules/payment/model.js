/**
 * Payment model - collection: `payments` (one of the 5 application
 * collections; still no extra collections - R1).
 *
 * Rows are written ONLY by signature-verified webhook events (VALID /
 * FAILED / CANCELLED) and the admin refund flow (refundStatus). One order
 * may hold several rows (an expired/FAILED try, then a VALID one) linked
 * by orderId + tranId.
 *
 * Idempotency guards (plan 9.3):
 *  - sessionId  - unique: one row per Checkout Session;
 *  - stripeEventId - unique sparse: one processed webhook event per row.
 */
import mongoose from "mongoose";

export const PAYMENT_STATUSES = ["VALID", "FAILED", "CANCELLED"];
export const REFUND_STATUSES = ["none", "pending", "succeeded", "failed"];

const paymentSchema = new mongoose.Schema(
  {
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true },
    batchId: { type: mongoose.Schema.Types.ObjectId, ref: "Batch", required: true },
    tranId: { type: String, required: true },

    sessionId: { type: String, required: true, unique: true },
    paymentIntentId: { type: String, default: "" }, // refund target
    // Claimed by the webhook event that created the row (plan 9.3).
    stripeEventId: { type: String, unique: true, sparse: true },

    // BDT, from Stripe session.amount_total / 100 - never from a client.
    amount: { type: Number, required: true },
    currency: { type: String, default: "bdt" },

    status: { type: String, enum: PAYMENT_STATUSES, required: true },
    paymentMethod: { type: String, default: "card" },

    refundStatus: { type: String, enum: REFUND_STATUSES, default: "none" },
    stripeRefundId: { type: String, default: "" },
    refundedAmount: { type: Number, default: 0 },
    refundedAt: { type: Date, default: null },

    // Copied for history / analytics (plan 6.5).
    buyerEmail: { type: String, required: true },
    operatorEmail: { type: String, required: true },
    cropName: { type: String, default: "" },
  },
  { collection: "payments", timestamps: true }
);

// Plan 6.5 indexes (sessionId + stripeEventId unique via the field defs).
paymentSchema.index({ paymentIntentId: 1 });
paymentSchema.index({ orderId: 1 });
paymentSchema.index({ tranId: 1 });
paymentSchema.index({ status: 1 });
paymentSchema.index({ refundStatus: 1 });
paymentSchema.index({ buyerEmail: 1 });
paymentSchema.index({ operatorEmail: 1 });

export default mongoose.models.Payment || mongoose.model("Payment", paymentSchema);
