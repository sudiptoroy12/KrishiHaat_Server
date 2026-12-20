/**
 * AI service - the Harvest Assistant (plan 10).
 *
 * Builds the Gemini prompt from THREE parts:
 *   1. the fixed KrishiHaat system instruction (on-topic, concise),
 *   2. a compact digest of REAL platform data - open batches with
 *      availableKg > 0 plus the active crop list - so answers are about
 *      this platform, not generic farming,
 *   3. the buyer's message.
 *
 * The Gemini key never leaves the server (R5): the browser calls
 * POST /api/ai/assistant, never Google.
 *
 * NOTE: this module has no model - it only READS batch/crop data and
 * must never create a collection.
 */
import Batch from "../batch/model.js";
import Crop from "../crop/model.js";
import ApiError from "../../utils/apiError.js";
import { requireString } from "../../utils/validate.js";
import { getGenAI, isGeminiConfigured } from "../../config/gemini.js";
import env from "../../config/env.js";

/** Plan 10 - verbatim system instruction. */
const SYSTEM_INSTRUCTION =
  "You are KrishiHaat's friendly farm-produce assistant for Bangladeshi harvest pre-orders. " +
  "Stay on topic: crops, districts, harvest seasons, ordering, delivery, payments. " +
  "Recommend only from the data provided; if the data doesn't cover the question, say so politely. " +
  "Keep answers concise.";

/** Cap the injected data so the prompt stays small on the free tier. */
const MAX_BATCHES = 20;
const MAX_CROPS = 30;
const MAX_MESSAGE = 2000;

/**
 * Real-data digest (plan 10): current open batches + active crops.
 * Format is compact plain text - the model only needs to read it.
 */
async function buildDataDigest() {
  const [batches, crops] = await Promise.all([
    Batch.find({ status: "open", availableKg: { $gt: 0 } })
      .sort({ harvestDate: 1 })
      .limit(MAX_BATCHES)
      .select("title cropName category district harvestDate pricePerKg availableKg minOrderKg deliveryCharge farmName")
      .lean(),
    Crop.find({ isActive: true })
      .sort({ name: 1 })
      .limit(MAX_CROPS)
      .select("name category season")
      .lean(),
  ]);

  const lines = ["OPEN HARVEST BATCHES (available now):"];
  if (batches.length === 0) {
    lines.push("(none right now)");
  }
  for (const b of batches) {
    lines.push(
      `- "${b.title}" | crop: ${b.cropName} (${b.category}) | district: ${b.district} | ` +
        `harvest: ${b.harvestDate.toISOString().slice(0, 10)} | ${b.pricePerKg} BDT/kg | ` +
        `available: ${b.availableKg} kg | min order: ${b.minOrderKg} kg | ` +
        `delivery: ${b.deliveryCharge} BDT | farm: ${b.farmName || "-"}`
    );
  }

  lines.push("", "ACTIVE CROPS WE LIST:");
  if (crops.length === 0) {
    lines.push("(none right now)");
  }
  for (const c of crops) {
    lines.push(`- ${c.name} (${c.category})${c.season ? ` - season: ${c.season}` : ""}`);
  }

  return lines.join("\n");
}

/** Friendly, non-technical message for each class of Gemini failure. */
function mapGeminiError(err) {
  const status = err?.status ?? err?.statusCode;
  if (status === 429) {
    // Free-tier quota (plan 10 - the /ai page shows this as a toast).
    return new ApiError(
      429,
      "The assistant is receiving a lot of questions right now - please wait a minute and try again"
    );
  }
  if (status === 400 || status === 401 || status === 403) {
    // Key problem - server misconfiguration, never blame the buyer.
    console.error(`[ai] Gemini rejected the request (${status}): ${err?.message}`);
    return new ApiError(503, "The assistant is temporarily unavailable - please try again later");
  }
  if (status >= 500 || status === undefined) {
    console.error(`[ai] Gemini request failed (${status ?? "network"}): ${err?.message}`);
    return new ApiError(502, "The assistant could not reach its AI service - please try again later");
  }
  console.error(`[ai] unexpected Gemini error (${status}): ${err?.message}`);
  return new ApiError(502, "The assistant had a problem - please try again later");
}

/**
 * POST /ai/assistant - ask the Harvest Assistant.
 * Request: { message } (plan 13). Response: { reply }.
 */
export async function askAssistant(body) {
  const message = requireString(body, "message", { min: 1, max: MAX_MESSAGE });

  if (!isGeminiConfigured()) {
    // Key still the template placeholder (or unset) - fail fast and clearly.
    throw new ApiError(503, "The AI assistant is not configured on this server yet");
  }

  const digest = await buildDataDigest();
  const prompt = `REAL PLATFORM DATA:\n${digest}\n\nBUYER'S QUESTION:\n${message}`;

  let response;
  try {
    response = await getGenAI().models.generateContent({
      model: env.GEMINI_MODEL,
      contents: prompt,
      config: { systemInstruction: SYSTEM_INSTRUCTION },
    });
  } catch (err) {
    throw mapGeminiError(err);
  }

  const reply = typeof response?.text === "string" ? response.text.trim() : "";
  if (!reply) {
    console.error("[ai] Gemini returned an empty response");
    throw new ApiError(502, "The assistant gave an empty answer - please try again");
  }
  return { reply };
}
