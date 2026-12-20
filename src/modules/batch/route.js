/**
 * Batch routes (module/batch) - registered with FULL paths; routes/index.js
 * mounts this router at the /api root.
 *
 * GET    /api/batches               public list (Challenges 1 + 3)
 * GET    /api/batches/mine          operator's own batches (before /:id!)
 * GET    /api/batches/:id           public details
 * POST   /api/batches               verified operator
 * PATCH  /api/batches/:id           owner operator, only while open
 * DELETE /api/batches/:id           owner operator, no active orders
 * PATCH  /api/batches/:id/status    owner operator (open->dispatched/cancelled,
 *                                   dispatched->delivered + order sync)
 * GET    /api/batches/:id/orders    owner operator buyer list + summary
 * GET    /api/admin/batches         admin read-only (status filter)
 *
 * Access control: verifyToken + verifyOperator (+ requireVerified for every
 * mutation - only verified operators manage batches, Challenge 2).
 */
import express from "express";

import verifyToken from "../../middlewares/verifyToken.js";
import { verifyAdmin, verifyOperator, requireVerified } from "../../middlewares/verifyRole.js";
import * as batchController from "./controller.js";

const router = express.Router();

// Public browsing (Challenges 1 + 3).
router.get("/batches", batchController.list);

// Operator's own batches - MUST be registered before /:id, otherwise
// "mine" is captured as an id parameter.
router.get("/batches/mine", verifyToken, verifyOperator, batchController.listMine);

router.get("/batches/:id", batchController.get);

// Management - verified operators only.
router.post("/batches", verifyToken, verifyOperator, requireVerified, batchController.create);
router.patch("/batches/:id", verifyToken, verifyOperator, requireVerified, batchController.update);
router.delete("/batches/:id", verifyToken, verifyOperator, requireVerified, batchController.remove);
router.patch(
  "/batches/:id/status",
  verifyToken,
  verifyOperator,
  requireVerified,
  batchController.changeStatus
);

// Buyer list for one batch (owner only - read, so no verification gate).
router.get("/batches/:id/orders", verifyToken, verifyOperator, batchController.orders);

// Admin read-only overview.
router.get("/admin/batches", verifyToken, verifyAdmin, batchController.adminList);

export default router;
