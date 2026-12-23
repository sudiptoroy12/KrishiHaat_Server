import app from "../src/app.js";
import { connectDB } from "../src/config/db.js";

export default async function handler(req, res) {
  try {
    await connectDB();
    return app(req, res);
  } catch (error) {
    console.error("API initialization failed:", error);

    return res.status(503).json({
      success: false,
      message: "Service temporarily unavailable",
    });
  }
}