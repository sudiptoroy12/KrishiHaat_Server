/**
 * Order model - collection: `orders` (one of the 5 application collections).
 *
 * Created only by logged-in buyers through POST /api/orders; `totalAmount`
 * is ALWAYS server-calculated (R2) and `tranId` is generated server-side.
 * Status/paymentStatus transitions happen through the batch transition
 * service and the Stripe webhook - never from a client payload.
 */
import mongoose from "mongoose";

export const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "dispatched",
  "delivered",
  "failed",
  "cancelled",
];

export const PAYMENT_STATUSES = [
  "unpaid",
  "paid",
  "refund_pending",
  "refunded",
  "refund_failed",
];

const orderSchema = new mongoose.Schema(
  {
    batchId: { type: mongoose.Schema.Types.ObjectId, ref: "Batch", required: true },

    // Denormalized copies from the batch (plan 6.4) - history stays stable
    // even if the batch is later edited or deleted.
    batchTitle: { type: String, required: true },
    cropName: { type: String, required: true },
    image: { type: String, default: "" },
    harvestDate: { type: Date },
    operatorEmail: { type: String, required: true },
    farmName: { type: String, default: "" },

    // From the logged-in user (token), never from the body (R3).
    buyerName: { type: String, default: "" },
    buyerEmail: { type: String, required: true },

    // From the order form.
    buyerPhone: { type: String, default: "" },
    deliveryAddress: { type: String, default: "" },
    deliveryDistrict: { type: String, default: "" },

    quantityKg: { type: Number, required: true, min: 1 },
    pricePerKg: { type: Number, required: true },
    deliveryCharge: { type: Number, default: 0 },

    // Server-calculated only: quantityKg * pricePerKg + deliveryCharge (R2).
    totalAmount: { type: Number, required: true, min: 0 },

    status: { type: String, enum: ORDER_STATUSES, default: "pending" },
    paymentStatus: { type: String, enum: PAYMENT_STATUSES, default: "unpaid" },

    // Unique human-readable reference (KH-XXXXXXXXXXXX), sent to Stripe as
    // metadata.tranId + client_reference_id.
    tranId: { type: String, required: true, unique: true },
  },
  { collection: "orders", timestamps: true }
);

// Plan 6.4 indexes (tranId unique via schema).
orderSchema.index({ buyerEmail: 1 });
orderSchema.index({ batchId: 1 });
orderSchema.index({ status: 1 });

export default mongoose.models.Order || mongoose.model("Order", orderSchema);
