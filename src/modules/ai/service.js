/**
 * AI service — builds the Gemini prompt:
 * 1. system instruction (friendly KrishiHaat farm-produce assistant, on topic),
 * 2. real data digest from MongoDB (open batches with availableKg > 0, active crops),
 * 3. the buyer's message.
 * Also owns rate limiting / free-tier error mapping.
 * (Implemented in a later phase.)
 *
 * NOTE: no model — this module must never create a collection.
 */
module.exports = {};
