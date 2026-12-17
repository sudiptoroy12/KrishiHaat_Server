/**
 * Central environment configuration (ES Modules).
 * - Loads `.env` from the server root (regardless of the current working directory).
 * - Fails fast with a clear message if a required secret is missing.
 * - Exports one frozen object — the rest of the app must read config from here,
 *   never from process.env directly.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(moduleDir, "../../.env") });

// Secrets/settings that must exist before the server starts.
const REQUIRED = ["MONGODB_URI", "JWT_SECRET", "BETTER_AUTH_SECRET", "CLIENT_URL"];

const missing = REQUIRED.filter((key) => !process.env[key]);
if (missing.length > 0) {
  console.error(`\n✖ Missing required environment variables: ${missing.join(", ")}`);
  console.error("  Fix: copy .env.example to .env in the server folder and fill in the values.\n");
  process.exit(1);
}

const env = Object.freeze({
  NODE_ENV: process.env.NODE_ENV || "development",
  PORT: Number(process.env.PORT) || 5000,

  MONGODB_URI: process.env.MONGODB_URI,

  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
  BETTER_AUTH_URL: process.env.BETTER_AUTH_URL || "http://localhost:5000",

  // CORS allowlist (comma separated) — production client domain goes here.
  CLIENT_URL: process.env.CLIENT_URL,
  get ALLOWED_ORIGINS() {
    return process.env.CLIENT_URL.split(",")
      .map((origin) => origin.trim())
      .filter(Boolean);
  },

  JWT_SECRET: process.env.JWT_SECRET,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || "7d",

  SSLCOMMERZ_BASE_URL: process.env.SSLCOMMERZ_BASE_URL || "https://sandbox.sslcommerz.com",
  SSLCOMMERZ_STORE_ID: process.env.SSLCOMMERZ_STORE_ID || "",
  SSLCOMMERZ_STORE_PASSWD: process.env.SSLCOMMERZ_STORE_PASSWD || "",
  PAYMENT_SUCCESS_URL: process.env.PAYMENT_SUCCESS_URL || "",
  PAYMENT_FAIL_URL: process.env.PAYMENT_FAIL_URL || "",
  PAYMENT_CANCEL_URL: process.env.PAYMENT_CANCEL_URL || "",
  CLIENT_PAYMENT_SUCCESS_URL: process.env.CLIENT_PAYMENT_SUCCESS_URL || "",
  CLIENT_PAYMENT_FAIL_URL: process.env.CLIENT_PAYMENT_FAIL_URL || "",
  CLIENT_PAYMENT_CANCEL_URL: process.env.CLIENT_PAYMENT_CANCEL_URL || "",

  // Gemini key stays on the server — never send it to the browser.
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || "",
  GEMINI_MODEL: process.env.GEMINI_MODEL || "gemini-2.0-flash",

  isProduction: (process.env.NODE_ENV || "development") === "production",
});

export default env;
