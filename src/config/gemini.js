/**
 * Google Gemini client (server-side only).
 * The key is read from env.js - this module is never imported by the client,
 * and the browser always calls POST /api/ai/assistant instead of Google (R5).
 */
import { GoogleGenAI } from "@google/genai";
import env from "./env.js";

let client = null;

/** True when the key is still the template placeholder (not configured). */
export function isGeminiConfigured() {
  return Boolean(env.GEMINI_API_KEY) && !env.GEMINI_API_KEY.startsWith("your-");
}

/** Lazy Gemini client - constructing it performs no network I/O. */
export function getGenAI() {
  if (!client) {
    const options = { apiKey: env.GEMINI_API_KEY };
    // httpOptions.timeout bounds EVERY generateContent attempt: without it
    // the SDK passes signal: undefined to fetch and a hung Gemini request
    // never settles (the /ai chat showed thinking dots forever). On timeout
    // fetch aborts with an error that has no HTTP status, so the service's
    // existing transient-retry (3 attempts, backoff) treats it like a
    // network drop and mapGeminiError ends at a friendly 502.
    const httpOptions = { timeout: env.GEMINI_TIMEOUT_MS };
    // Local endpoint override (the test suite's Gemini stub).
    if (env.GEMINI_BASE_URL) {
      httpOptions.baseUrl = env.GEMINI_BASE_URL;
    }
    options.httpOptions = httpOptions;
    client = new GoogleGenAI(options);
  }
  return client;
}
