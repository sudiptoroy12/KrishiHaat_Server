import mongoose from "mongoose";
import dotenv from "dotenv";
dotenv.config({ path: "./.env" });

const MONGODB_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/krishihaat_test";

mongoose
  .connect(MONGODB_URI)
  .then(() => console.log("DB connected"))
  .catch((e) => console.error("DB error:", e.message));

const batchSchema = new mongoose.Schema({
  cropId: { type: mongoose.Schema.Types.ObjectId, ref: "Crop", required: true },
  cropName: { type: String, required: true },
  category: { type: String, required: true },
  title: { type: String, required: true, trim: true },
  description: { type: String, default: "" },
  image: { type: String, default: "" },
  district: { type: String, required: true },
  harvestDate: { type: Date, required: true },
  totalKg: { type: Number, required: true, min: 1 },
  availableKg: { type: Number, required: true, min: 0 },
  pricePerKg: { type: Number, required: true, min: 1 },
  minOrderKg: { type: Number, required: true, min: 1 },
  deliveryCharge: { type: Number, default: 0, min: 0 },
  status: { type: String, enum: ["open", "dispatched", "delivered", "cancelled"], default: "open" },
  operatorName: { type: String, default: "" },
  operatorEmail: { type: String, required: true },
  farmName: { type: String, default: "" },
}, { collection: "batches", timestamps: true });
const Batch = mongoose.models.Batch || mongoose.model("Batch", batchSchema);

async function main() {
  // Use okra.jpg - genuine Bangladeshi vegetable image from public/images/
  // Note: No dedicated eggplant image exists in the asset set; okra.jpg is the best available vegetable representative
  const imageUrl = "/images/okra.jpg";

  const result1 = await Batch.updateOne(
    { title: "Rajshahi Winter Brinjal - February Harvest" },
    { $set: { image: imageUrl } }
  );
  console.log("Updated Rajshahi Winter Brinjal: " + result1.modifiedCount + " modified");

  const result2 = await Batch.updateOne(
    { title: "Khulna Fresh Brinjal - March Harvest" },
    { $set: { image: imageUrl } }
  );
  console.log("Updated Khulna Fresh Brinjal: " + result2.modifiedCount + " modified");

  // Verify
  const batches = await Batch.find({ cropName: "Brinjal" }).lean();
  console.log("\n=== Verification ===");
  batches.forEach((b) => {
    console.log("- " + b.title + ": image=" + b.image);
  });

  await mongoose.disconnect();
  console.log("\nDisconnected");
}

main().catch((e) => {
  console.error("Error:", e);
  mongoose.disconnect();
});
