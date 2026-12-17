/**
 * AI routes (module/ai) — mounted at /api/ai
 * Buyer:  POST /assistant   Harvest Assistant chatbot.
 *         Body: { message }. The service injects real open batches + active
 *         crops from MongoDB, adds the KrishiHaat system instruction, calls
 *         Gemini, returns { reply }.
 *
 * The Gemini API key lives ONLY in the server .env (config/gemini.js).
 * The browser calls this endpoint, never Google directly.
 * Access control: verifyToken + verifyUser (Challenge 2). Rate-limited.
 *
 * NOTE: this module has no model — it reads batch/crop data and must never
 * create a collection.
 */
const express = require("express");

const router = express.Router();

// Routes are registered here once the controller is implemented.

module.exports = router;
