/**
 * Upload routes - registered with FULL paths; routes/index.js mounts this
 * router at the /api root.
 *
 * POST   /api/uploads/image   upload an image through ImgBB -> { url }
 *
 * Deliberately PUBLIC (no verifyToken): the sign-up form must upload a
 * profile image BEFORE an account exists. Abuse is bounded by an IP rate
 * limit plus the strict mime/size validation in services/imgbb.js, and the
 * response only ever contains the ImgBB URL - never the key.
 */
import express from "express";

import rateLimit from "../../middlewares/rateLimit.js";
import * as uploadController from "./controller.js";

const router = express.Router();

router.post(
  "/uploads/image",
  rateLimit({
    windowMs: 60_000,
    max: 30,
    message: "Too many image uploads - please slow down",
  }),
  uploadController.uploadImage
);

export default router;
