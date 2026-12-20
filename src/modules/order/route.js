/**
 * Order routes (module/order) - registered with FULL paths; routes/index.js
 * mounts this router at the /api root.
 *
 * POST   /api/orders          any logged-in role - validate rules, recalc
 *                             totalAmount (R2), create pending/unpaid order
 *                             + Stripe Checkout Session -> { url }
 * GET    /api/orders/my       own orders (?status= filter) - before /:id!
 * GET    /api/orders/:id      single order (owner only;404 for others)
 *
 * Access control: verifyToken + verifyUser (plan 7.4 - all roles may order).
 * Ownership always filters by the JWT email, never by client input.
 */
import express from "express";

import verifyToken from "../../middlewares/verifyToken.js";
import { verifyUser } from "../../middlewares/verifyRole.js";
import * as orderController from "./controller.js";

const router = express.Router();

router.post("/orders", verifyToken, verifyUser, orderController.create);

// Literal path first - /:id would otherwise capture "my".
router.get("/orders/my", verifyToken, verifyUser, orderController.listMine);

router.get("/orders/:id", verifyToken, verifyUser, orderController.get);

export default router;
