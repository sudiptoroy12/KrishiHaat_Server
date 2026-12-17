/**
 * Crop routes (module/crop) — mounted at /api/crops
 * Public:  GET    /            list crops (?active=true for dropdowns)
 * Admin:   POST   /            create crop
 *          PATCH  /:id         update / activate / deactivate
 *          DELETE /:id         delete — only when no batch uses it
 *
 * Access control uses verifyToken + verifyAdmin (Challenge 2, later phase).
 */
const express = require("express");

const router = express.Router();

// Routes are registered here once the controller is implemented.

module.exports = router;
