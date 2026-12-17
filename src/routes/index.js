/**
 * API router — mounts every feature module (Module 57 pattern).
 * All endpoints live under /api.
 *
 * Full endpoint map: DEVELOPMENT_PLAN.md §8.
 */
const express = require("express");

const router = express.Router();

// Health check
router.use("/health", require("./health"));

// Feature modules: route → controller → service → model
router.use("/crops", require("../modules/crop/route"));
router.use("/batches", require("../modules/batch/route"));
router.use("/orders", require("../modules/order/route"));
router.use("/payment", require("../modules/payment/route"));
router.use("/ai", require("../modules/ai/route"));

// user + stats modules expose cross-cutting paths
// (profile, /admin/users, /user|operator|admin stats) — mounted at the API root.
router.use("/", require("../modules/user/route"));
router.use("/", require("../modules/stats/route"));

module.exports = router;
