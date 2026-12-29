/**
 * API route registry - mounted under /api by app.js.
 *
 * Registration order matters:
 *   1. health
 *   2. user module (owns POST /auth/token - MUST beat the Better Auth catch-all)
 *   3. Better Auth catch-all at /auth (sign-up, sign-in, session, OAuth...)
 *   4. application modules (disjoint paths: crops, batches, orders, payment, ai, stats)
 */
import express from "express";
import { toNodeHandler } from "better-auth/node";

import { getAuth } from "../config/betterauth.js";

import healthRouter from "./health.js";
import userRouter from "../modules/user/route.js";
import uploadRouter from "../modules/upload/route.js";
import cropRouter from "../modules/crop/route.js";
import batchRouter from "../modules/batch/route.js";
import orderRouter from "../modules/order/route.js";
import paymentRouter from "../modules/payment/route.js";
import aiRouter from "../modules/ai/route.js";
import statsRouter from "../modules/stats/route.js";

const router = express.Router();

// GET /api/health (public)
router.use("/health", healthRouter);

// User module: POST /api/auth/token, POST /api/auth/demo-login,
// /api/profile, /api/admin/users. Registered before the Better Auth handler
// so /auth/token and /auth/demo-login stay ours (7.3).
router.use(userRouter);

// Upload module: POST /api/uploads/image (ImgBB) - public by design so
// sign-up can attach a profile image before an account exists.
router.use(uploadRouter);

// Better Auth endpoints: /api/auth/* (sign-up, sign-in, get-session, OAuth...).
// Lazy: 503 until MongoDB is connected, then the instance is memoized.
let betterAuthNodeHandler = null;
router.use("/auth", (req, res, next) => {
  const auth = getAuth();
  if (!auth) {
    return res.status(503).json({
      success: false,
      message: "Auth service is not ready yet (database connecting)",
    });
  }
  if (!betterAuthNodeHandler) {
    betterAuthNodeHandler = toNodeHandler(auth);
  }
  return betterAuthNodeHandler(req, res, next);
});

// Application modules (each registers its full paths - see module route files).
router.use(cropRouter);
router.use(batchRouter);
router.use(orderRouter);
router.use(paymentRouter);
router.use(aiRouter);
router.use(statsRouter);

export default router;
