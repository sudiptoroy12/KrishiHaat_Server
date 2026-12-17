/**
 * API router — mounts every feature module (Module 57 pattern).
 * All endpoints live under /api.
 *
 * Full endpoint map: DEVELOPMENT_PLAN.md §8.
 * Note: ESM requires explicit file extensions on relative imports.
 */
import express from "express";

import healthRouter from "./health.js";
import cropRouter from "../modules/crop/route.js";
import batchRouter from "../modules/batch/route.js";
import orderRouter from "../modules/order/route.js";
import paymentRouter from "../modules/payment/route.js";
import aiRouter from "../modules/ai/route.js";
import userRouter from "../modules/user/route.js";
import statsRouter from "../modules/stats/route.js";

const router = express.Router();

// Health check
router.use("/health", healthRouter);

// Feature modules: route → controller → service → model
router.use("/crops", cropRouter);
router.use("/batches", batchRouter);
router.use("/orders", orderRouter);
router.use("/payment", paymentRouter);
router.use("/ai", aiRouter);

// user + stats modules expose cross-cutting paths
// (profile, /admin/users, /user|operator|admin stats) — mounted at the API root.
router.use("/", userRouter);
router.use("/", statsRouter);

export default router;
