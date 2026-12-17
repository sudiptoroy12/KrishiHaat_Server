/**
 * Stats routes (module/stats) — mounted at the /api root:
 * Buyer:     GET /user/stats       total orders, active orders, kg purchased, total spent
 * Operator:  GET /operator/stats   total batches, open batches, kg sold, revenue
 * Admin:     GET /admin/stats      users, operators (+pending), batches, revenue
 *                               + 1 chart series (revenue by crop category or
 *                                 orders per month)
 *
 * All numbers come from MongoDB aggregation pipelines ($match, $group, $sum).
 * Access control: verifyToken + role middleware (Challenge 2).
 *
 * NOTE: this module has no model — it only aggregates over existing
 * collections and must never create one.
 */
const express = require("express");

const router = express.Router();

// Routes are registered here once the controller is implemented.

module.exports = router;
