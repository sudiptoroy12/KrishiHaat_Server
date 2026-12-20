/**
 * User routes (module/user) - registered with FULL paths; routes/index.js
 * mounts this router at the /api root (BEFORE the Better Auth /auth
 * catch-all, so POST /auth/token stays ours).
 *
 * POST   /api/auth/token          exchange Better Auth session -> our JWT
 * GET    /api/profile             current user            (any logged-in role)
 * PATCH  /api/profile             whitelisted update      (any logged-in role)
 * GET    /api/admin/users         list users (?role=&search=)   (admin)
 * PATCH  /api/admin/users/:id/verify  verify/unverify operator   (admin)
 *
 * Access control: verifyToken / verifyToken + verifyAdmin (Challenge 2).
 * This module owns the `users` Mongoose model (shared with Better Auth).
 */
import express from "express";

import verifyToken from "../../middlewares/verifyToken.js";
import { verifyAdmin } from "../../middlewares/verifyRole.js";
import rateLimit from "../../middlewares/rateLimit.js";
import * as userController from "./controller.js";

const router = express.Router();

// JWT exchange - no verifyToken: the caller presents a Better Auth session
// token instead of our JWT (that is the whole point of this endpoint).
// Rate limited per IP (plan 16: rate limit on the auth token exchange).
router.post(
  "/auth/token",
  rateLimit({ windowMs: 60_000, max: 30, message: "Too many token requests - please slow down" }),
  userController.exchangeToken
);

// Profile (any authenticated role - plan 7.4)
router.get("/profile", verifyToken, userController.getProfile);
router.patch("/profile", verifyToken, userController.updateProfile);

// Admin user management (Challenge 2)
router.get("/admin/users", verifyToken, verifyAdmin, userController.listUsers);
router.patch(
  "/admin/users/:id/verify",
  verifyToken,
  verifyAdmin,
  userController.verifyUserAccount
);

export default router;
