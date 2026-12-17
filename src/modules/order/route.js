/**
 * Order routes (module/order) — mounted at /api/orders
 * Buyer:  POST /              create pre-order → server recalculates totalAmount,
 *                              saves pending/unpaid order with unique tranId,
 *                              starts SSLCommerz payment, returns GatewayPageURL
 *         GET  /my?status=    my orders (scoped to the token's email)
 *         GET  /:id           single order (owner only — payment result pages)
 *
 * Access control: verifyToken + verifyUser (Challenge 2).
 */
const express = require("express");

const router = express.Router();

// Routes are registered here once the controller is implemented.

module.exports = router;
