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
 * Reliability: transient Gemini failures (5xx - notably 503 UNAVAILABLE
 * under high demand - and network drops) are retried with bounded
 * exponential backoff + jitter (max 3 total attempts). 400/401/403/429
 * are never retried; after the last attempt the existing error mapping
 * applies unchanged (5xx -> friendly 502, quota -> friendly 429).
 * A per-attempt TIMEOUT is also never retried: it already consumed the
 * full single-attempt budget (config/gemini.js httpOptions.timeout), and
 * retrying it would stack attempts past the chat client's 40s AbortSignal
 * while a hung provider can only hang again. Fast failures still get all
 * three attempts.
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

/* ------------------------------------------------------------------ */
/* Bounded retry for transient Gemini failures (503 UNAVAILABLE etc.)  */
/* ------------------------------------------------------------------ */

/** Total attempts per request (1 initial + at most 2 retries). */
const MAX_ATTEMPTS = 3;
/** Exponential backoff base: delays are 250ms, then 500ms (+ jitter). */
const RETRY_BASE_MS = 250;
/** Jitter spread: up to +25% of each delay, so clients don't align. */
const RETRY_JITTER_RATIO = 0.25;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Retry ONLY what is likely to heal on its own:
 *  - 5xx (notably 503 UNAVAILABLE - temporary high demand),
 *  - no status at all (network drop / timeout).
 * Never: 400/401/403 (request or key problems - retrying cannot help)
 * and 429 (quota - retrying only makes the free tier worse).
 */
function isTransientGeminiError(err) {
  const status = err?.status ?? err?.statusCode;
  if (status === undefined) return true;
  if (status === 429) return false;
  return status >= 500;
}

/**
 * True when THIS attempt was cut short by our per-attempt timer
 * (config/gemini.js httpOptions.timeout). A timeout already spent the
 * largest single-attempt budget we allow, so retrying it would stack
 * attempts past the chat client's own 40s AbortSignal - the sequence ends
 * here and mapGeminiError reports the honest 502. Fast failures (5xx,
 * network drops) still get the full retry budget.
 *
 * Detected from the SDK's raw abort error (the SDK rethrows fetch's
 * DOMException unchanged) OR from elapsed time, so SDK error-wrapping
 * changes cannot silently re-enable runaway retries: a response arriving
 * within the timeout window is a real answer, everything else is a stall.
 */
function wasAttemptTimedOut(err, elapsedMs) {
  const name = err?.name;
  if (name === "AbortError" || name === "TimeoutError" || name === "APIUserAbortError") {
    return true;
  }
  return elapsedMs >= env.GEMINI_TIMEOUT_MS - 100;
}

/**
 * generateContent with bounded retries: max 3 total attempts, exponential
 * backoff with jitter between attempts. The final error (transient or not)
 * is rethrown unchanged so mapGeminiError keeps its existing contract.
 */
async function generateContentWithRetry(payload) {
  let lastError = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const startedAt = Date.now();
    try {
      return await getGenAI().models.generateContent(payload);
    } catch (err) {
      lastError = err;
      const elapsedMs = Date.now() - startedAt;
      if (
        !isTransientGeminiError(err) ||
        wasAttemptTimedOut(err, elapsedMs) ||
        attempt === MAX_ATTEMPTS
      ) {
        throw err;
      }
      const backoff = RETRY_BASE_MS * 2 ** (attempt - 1);
      const delayMs = Math.round(backoff * (1 + Math.random() * RETRY_JITTER_RATIO));
      console.warn(
        `[ai] transient Gemini error (attempt ${attempt}/${MAX_ATTEMPTS}), retrying in ${delayMs}ms`
      );
      await sleep(delayMs);
    }
  }
  throw lastError; // unreachable - the loop always returns or throws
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
    // Bounded retries (3 attempts, exponential backoff + jitter) for
    // transient 5xx / network failures - e.g. Gemini 503 UNAVAILABLE.
    response = await generateContentWithRetry({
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
