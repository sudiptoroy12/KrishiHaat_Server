/**
 * User routes (module/user) — mounted at the /api root because it owns
 * cross-cutting paths:
 * Profile (any logged-in role):  GET   /profile
 *                               PATCH /profile      (whitelist: name, image,
 *                                   phone, district, address, farmName —
 *                                   NEVER email/role/isVerified)
 * Admin:                         GET   /admin/users?role=
 *                               PATCH /admin/users/:id/verify   (verify operator)
 *
 * Access control: verifyToken / verifyToken + verifyAdmin (Challenge 2).
 * This module owns the `users` Mongoose model (shared with Better Auth).
 */
const express = require("express");

const router = express.Router();

// Routes are registered here once the controller is implemented.

module.exports = router;
