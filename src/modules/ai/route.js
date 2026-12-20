/**
 * AI routes (module/ai) - registered with FULL paths; routes/index.js
 * mounts this router at the /api root.
 *
 * POST /api/ai/assistant   user (verifyToken + verifyUser) - Harvest
 *                          Assistant chatbot: system instruction + real
 *                          open-batch/crop data injected -> { reply };
 *                          rate-limited 10/min/user (plan 10)
 *
 * The Gemini API key lives ONLY in the server .env (config/gemini.js).
 * The browser calls this endpoint, never Google directly (R5).
 *
 * NOTE: this module has no model - it reads batch/crop data and must
 * never create a collection.
 */
import express from "express";

import verifyToken from "../../middlewares/verifyToken.js";
import { verifyUser } from "../../middlewares/verifyRole.js";
import rateLimit from "../../middlewares/rateLimit.js";
import * as aiController from "./controller.js";

const router = express.Router();

router.post(
  "/ai/assistant",
  verifyToken,
  verifyUser,
  // Protect the free tier: 10 requests per minute per user (plan 10).
  // Runs AFTER verifyUser so the key is the account email, not the IP -
  // one user behind a shared NAT cannot starve the others.
  rateLimit({
    windowMs: 60_000,
    max: 10,
    keyFn: (req) => req.user?.email || req.ip,
    message: "Too many AI requests - please wait a minute and try again",
  }),
  aiController.assistant
);

export default router;
