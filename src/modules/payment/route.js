/**
 * Payment routes (module/payment) - registered with FULL paths;
 * routes/index.js mounts this router at the /api root.
 *
 * POST /api/payment/webhook       Stripe - NO auth middleware: the
 *                                 stripe-signature over the raw body IS
 *                                 the authentication (app.js mounts
 *                                 express.raw for this path first)
 * GET  /api/payment/session       user - display-only session lookup
 * POST /api/payment/refunds       admin - refund a refund_pending order
 * GET  /api/payments/my           user - own payment history
 * GET  /api/admin/payments        admin - all transactions + revenue
 *
 * Access control: verifyToken + verifyUser / verifyAdmin (plan 7.4).
 * Ownership always filters by the JWT email, never by client input.
 */
import express from "express";

import verifyToken from "../../middlewares/verifyToken.js";
import { verifyAdmin, verifyUser } from "../../middlewares/verifyRole.js";
import * as paymentController from "./controller.js";

const router = express.Router();

// Signature-verified Stripe callbacks (raw body prepared by app.js).
// Alias: the production Stripe endpoint is configured as the plural
// /api/payments/webhook. Both paths run the identical handler, so signature
// verification, idempotency and payment logic are unchanged.
router.post("/payment/webhook", paymentController.webhook);
router.post("/payments/webhook", paymentController.webhook);

// Display-only Checkout session lookup for /payment/success.
router.get("/payment/session", verifyToken, verifyUser, paymentController.session);

// Admin refund flow (plan 9.4).
router.post("/payment/refunds", verifyToken, verifyAdmin, paymentController.refund);

// Payment history.
router.get("/payments/my", verifyToken, verifyUser, paymentController.my);
router.get("/admin/payments", verifyToken, verifyAdmin, paymentController.adminList);

export default router;
