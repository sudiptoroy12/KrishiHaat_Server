/**
 * Payment routes (module/payment) — mounted at /api/payment
 * SSLCommerz callbacks (server-to-server, trusted only after Validation API check):
 *         POST /success   validate val_id → confirm order → atomic availableKg
 *                         decrement (Challenge 4) → VALID payment record → redirect
 *         POST /fail      order → failed + FAILED record → redirect
 *         POST /cancel    order → failed + CANCELLED record → redirect
 * Buyer:  GET  /my        my payment history
 * Admin:  (see /api/admin/payments — all transactions + total valid revenue)
 *
 * success/fail/cancel URLs must point to the DEPLOYED server, never localhost.
 */
const express = require("express");

const router = express.Router();

// Routes are registered here once the controller is implemented.

module.exports = router;
