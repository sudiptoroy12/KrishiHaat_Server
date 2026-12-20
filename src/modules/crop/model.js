/**
 * Crop model - collection: `crops` (one of the 5 application collections).
 * Master data owned by the admin: full CRUD, but a crop referenced by any
 * batch can only be deactivated, never deleted (plan 6.2).
 */
import mongoose from "mongoose";

/** The 6 categories - mirrors client/src/lib/categories.ts exactly. */
export const CROP_CATEGORIES = [
  "Fruit",
  "Vegetable",
  "Rice & Grain",
  "Fish",
  "Honey & Dairy",
  "Spice",
];

const cropSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, unique: true },
    category: { type: String, enum: CROP_CATEGORIES, required: true },
    image: { type: String, default: "" },
    season: { type: String, default: "" },
    description: { type: String, default: "" },
    // Inactive crops cannot be used for new batches (checked at batch create).
    isActive: { type: Boolean, default: true },
    createdAt: { type: Date, default: Date.now },
  },
  { collection: "crops" }
);

// Plan 6.2 indexes: name unique (via schema), category filter, isActive.
cropSchema.index({ category: 1 });
cropSchema.index({ isActive: 1 });

export default mongoose.models.Crop || mongoose.model("Crop", cropSchema);
