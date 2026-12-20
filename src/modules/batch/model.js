/**
 * Batch Mongoose model - collection: `batches` (one of the 5 application
 * collections). Created/managed only by VERIFIED operators; `availableKg`
 * decreases exclusively through webhook-verified payments (plan 9.2).
 */
import mongoose from "mongoose";

export const BATCH_STATUSES = ["open", "dispatched", "delivered", "cancelled"];

const batchSchema = new mongoose.Schema(
  {
    cropId: { type: mongoose.Schema.Types.ObjectId, ref: "Crop", required: true },
    // Denormalized copies from the crop (plan 6.3).
    cropName: { type: String, required: true },
    category: { type: String, required: true },

    title: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    image: { type: String, default: "" },
    district: { type: String, required: true },

    harvestDate: { type: Date, required: true }, // orders close on this date

    totalKg: { type: Number, required: true, min: 1 },
    // Starts at totalKg; atomic $inc only after a verified payment (9.2).
    availableKg: { type: Number, required: true, min: 0 },

    pricePerKg: { type: Number, required: true, min: 1 }, // BDT
    minOrderKg: { type: Number, required: true, min: 1 },
    deliveryCharge: { type: Number, default: 0, min: 0 },

    status: { type: String, enum: BATCH_STATUSES, default: "open" },

    // Copied from the operator's account at creation (never from the body).
    operatorName: { type: String, default: "" },
    operatorEmail: { type: String, required: true },
    farmName: { type: String, default: "" },
  },
  {
    collection: "batches",
    timestamps: true,
  }
);

// Plan 6.3 indexes.
batchSchema.index({ status: 1, harvestDate: 1 });
batchSchema.index({ operatorEmail: 1 });
batchSchema.index({ cropId: 1 });
batchSchema.index({ district: 1 });
batchSchema.index({ category: 1 });

export default mongoose.models.Batch || mongoose.model("Batch", batchSchema);
