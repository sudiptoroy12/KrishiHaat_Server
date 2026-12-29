/**
 * Central environment configuration (ES Modules).
 * - Loads `.env` from the server root (regardless of the current working directory).
 * - Fails fast with a clear message if a required secret is missing.
 * - Exports one frozen object - the rest of the app must read config from here,
 *   never from process.env directly.
 *
 * Payment provider: Stripe Checkout in TEST mode (DEVELOPMENT_PLAN.md 9).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(moduleDir, "../../.env") });

// Secrets/settings that must exist before the server starts.
const REQUIRED = [
  "MONGODB_URI",
  "JWT_SECRET",
  "BETTER_AUTH_SECRET",
  "CLIENT_URL",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
];
const missing = REQUIRED.filter((key) => !process.env[key]);

if (missing.length > 0) {
  throw new Error(
    `Missing required environment variables: ${missing.join(", ")}`
  );
}

const env = Object.freeze({
  NODE_ENV: process.env.NODE_ENV || "development",
  PORT: Number(process.env.PORT) || 5000,

  MONGODB_URI: process.env.MONGODB_URI,

  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
  BETTER_AUTH_URL: process.env.BETTER_AUTH_URL || "http://localhost:5000",

  // CORS allowlist (comma separated) - also fed to Better Auth trustedOrigins.
  get ALLOWED_ORIGINS() {
    return process.env.CLIENT_URL.split(",")
      .map((origin) => origin.trim())
      .filter(Boolean);
  },

  JWT_SECRET: process.env.JWT_SECRET,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || "7d",

  // Stripe Checkout - TEST MODE ONLY (sk_test_... / whsec_...).
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  // BDT is a supported Stripe presentment currency (DEVELOPMENT_PLAN.md 9).
  STRIPE_CURRENCY: (process.env.STRIPE_CURRENCY || "bdt").toLowerCase(),
  // Optional API endpoint override - used with stripe-mock / a local mock
  // in the test suite (Stripe documents host/port/protocol for this).
  // Empty = the real Stripe API.
  STRIPE_API_HOST: process.env.STRIPE_API_HOST || "",
  STRIPE_API_PORT: Number(process.env.STRIPE_API_PORT) || 0,
  STRIPE_API_PROTOCOL: process.env.STRIPE_API_PROTOCOL || "",

  // Where Stripe sends the buyer after Checkout (client pages, never localhost API).
  CLIENT_PAYMENT_SUCCESS_URL:
    process.env.CLIENT_PAYMENT_SUCCESS_URL || "http://localhost:3000/payment/success",
  CLIENT_PAYMENT_FAIL_URL:
    process.env.CLIENT_PAYMENT_FAIL_URL || "http://localhost:3000/payment/fail",
  CLIENT_PAYMENT_CANCEL_URL:
    process.env.CLIENT_PAYMENT_CANCEL_URL || "http://localhost:3000/payment/cancel",

  // Google OAuth login - optional; the provider is disabled when absent.
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || "",
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET || "",

  // ImgBB image hosting - stays on the server. The browser never talks to
  // ImgBB with this key; uploads go through POST /api/uploads/image which
  // attaches the key to the OUTBOUND ImgBB request only.
  IMGBB_API_KEY: process.env.IMGBB_API_KEY || "",
  // Optional endpoint override - the test suite points this at a local
  // ImgBB stub so the suite stays offline. Empty = the real ImgBB API.
  IMGBB_API_URL: process.env.IMGBB_API_URL || "https://api.imgbb.com",

  // Gemini key stays on the server - never send it to the browser.
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || "",
  // Google RETIRED gemini-2.0-flash (verified 404 NOT_FOUND: "This model
  // models/gemini-2.0-flash is no longer available"), so the fallback must
  // be a model that exists - any environment without GEMINI_MODEL would
  // otherwise fail every assistant request.
  GEMINI_MODEL: process.env.GEMINI_MODEL || "gemini-3.8-flash",
  // Optional API endpoint override - used by the test suite's local Gemini
  // stub (the SDK documents httpOptions.baseUrl for this). Empty = Google.
  GEMINI_BASE_URL: process.env.GEMINI_BASE_URL || "",
  // Per-attempt Gemini HTTP timeout (ms). Without it the SDK passes
  // signal: undefined to fetch and a hung provider request waits forever,
  // which stalled POST /api/ai/assistant (stuck thinking dots). The test
  // suite lowers this to keep the hang test fast.
  // 20s, not 10s: healthy gemini-3.8-flash calls were measured up to ~16s
  // (and the model occasionally stalls past 45s), so a 10s budget aborted
  // would-be successes. Paired with the service rule "a timeout ends the
  // retry sequence", the worst case stays ~31s - inside the chat client's
  // own 40s AbortSignal budget.
  GEMINI_TIMEOUT_MS: Number(process.env.GEMINI_TIMEOUT_MS) || 20000,

  // One-click demo login on /login (POST /api/auth/demo-login).
  // Server-only credentials - never returned to or logged for the browser.
  // The password for the three demo accounts lives ONLY here (env), either
  // shared via DEMO_LOGIN_PASSWORD or per role via DEMO_*_PASSWORD (which
  // takes precedence when set). Emails default to the demo accounts and
  // can be overridden per deployment. DEMO_LOGIN_ENABLED=false is a kill
  // switch (demo login also stays off with 503 until a password is set).
  DEMO_LOGIN_ENABLED: (process.env.DEMO_LOGIN_ENABLED || "true").trim().toLowerCase() !== "false",
  DEMO_LOGIN_PASSWORD: process.env.DEMO_LOGIN_PASSWORD || "",
  DEMO_ADMIN_PASSWORD: process.env.DEMO_ADMIN_PASSWORD || "",
  DEMO_OPERATOR_PASSWORD: process.env.DEMO_OPERATOR_PASSWORD || "",
  DEMO_BUYER_PASSWORD: process.env.DEMO_BUYER_PASSWORD || "",
  DEMO_ADMIN_EMAIL: process.env.DEMO_ADMIN_EMAIL || "admin@gmail.com",
  DEMO_OPERATOR_EMAIL: process.env.DEMO_OPERATOR_EMAIL || "operator@gmail.com",
  DEMO_BUYER_EMAIL: process.env.DEMO_BUYER_EMAIL || "shuvo@gmail.com",

  isProduction: (process.env.NODE_ENV || "development") === "production",
});

export default env;
