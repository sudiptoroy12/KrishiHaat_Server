/**
 * Stats routes (module/stats) - registered with FULL paths; routes/index.js
 * mounts this router at the /api root.
 *
 * GET /api/user/stats       user      total orders, active orders, kg
 *                                     purchased, total spent
 * GET /api/operator/stats   operator  total batches, open batches, kg
 *                                     sold, revenue (own batches)
 * GET /api/admin/stats      admin     users, operators (+pending),
 *                                     batches, revenue + orders-per-month
 *                                     chart series
 *
 * All numbers come from MongoDB aggregation pipelines ($match, $group,
 * $sum) - never from a client (R2/R4); user/operator numbers are scoped
 * by the JWT email (R3).
 *
 * NOTE: this module has no model - it only aggregates over existing
 * collections and must never create one.
 */
import express from "express";

import verifyToken from "../../middlewares/verifyToken.js";
import { verifyAdmin, verifyOperator, verifyUser } from "../../middlewares/verifyRole.js";
import * as statsController from "./controller.js";

const router = express.Router();

// Any logged-in role may read its own numbers (plan 7.4).
router.get("/user/stats", verifyToken, verifyUser, statsController.user);
router.get("/operator/stats", verifyToken, verifyOperator, statsController.operator);
router.get("/admin/stats", verifyToken, verifyAdmin, statsController.admin);

export default router;
