/**
 * KrishiHaat server test suite - plain Node (no test framework).
 *
 * Spawns the API server on TEST_PORT, waits for /api/health, then runs
 * HTTP integration assertions against the live app, plus direct MongoDB
 * checks for the security rules (never-trust-the-client guarantees).
 *
 * Usage:  node tests/run-tests.mjs
 * Exit code 0 = all green, 1 = failures.
 *
 * Sections are added as modules land (user -> crop -> batch -> order ->
 * payment -> ai -> stats).
 */
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import mongoose from "mongoose";
import Stripe from "stripe";

import env from "../src/config/env.js";
import { signToken } from "../src/utils/jwt.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = process.env.TEST_PORT || 5055;
const BASE = `http://127.0.0.1:${PORT}/api`;
// Secrets the spawned server uses for the mock Stripe - the test process
// must sign webhook payloads with the SAME secret.
const MOCK_STRIPE_KEY = "sk_test_mock_key_for_offline_tests";
const MOCK_WEBHOOK_SECRET = "whsec_test_mock_secret";

/* ------------------------------------------------------------------ */
/* Tiny test harness                                                   */
/* ------------------------------------------------------------------ */
let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    failures.push({ name, err });
    console.log(`  FAIL  ${name}\n        ${err.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || "assertion failed");
}

function assertEq(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg || "value"}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

/* ------------------------------------------------------------------ */
/* HTTP helper                                                         */
/* ------------------------------------------------------------------ */
async function api(method, p, { token, body, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (body !== undefined) h["content-type"] = "application/json";
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: h,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON response */
  }
  return { status: res.status, data, headers: res.headers };
}

/*
 * Mock Stripe (offline E2E for checkout + webhook).
 * The Stripe SDK is pointed here via STRIPE_API_HOST/PORT/PROTOCOL (the
 * documented host/port/protocol override), so session creation, session
 * retrieval and refunds run for real against local JSON endpoints - no
 * network, no keys. Webhook signatures are generated locally too.
 */
let mockStripe = null;

/**
 * The Stripe SDK posts application/x-www-form-urlencoded with bracket
 * notation (line_items[0][price_data][unit_amount]=125000). Unflatten it;
 * accept JSON too for convenience.
 */
function parseStripeBody(body, contentType) {
  if (!body) return {};
  if (!(contentType || "").toLowerCase().includes("application/x-www-form-urlencoded")) {
    return JSON.parse(body);
  }
  const out = {};
  for (const [key, value] of new URLSearchParams(body)) {
    const parts = key.replace(/\]/g, "").split("[");
    let cur = out;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const p = parts[i];
      if (cur[p] === undefined) cur[p] = /^\d+$/.test(parts[i + 1]) ? [] : {};
      cur = cur[p];
    }
    cur[parts[parts.length - 1]] = value;
  }
  return out;
}

async function startMockStripe() {
  const sessions = new Map(); // id -> session object (mutable by tests)
  const control = { failNextCreates: 0, failNextRefunds: 0 };

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const url = new URL(req.url, "http://mock");
      const send = (code, obj) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      let payload = {};
      try {
        payload = parseStripeBody(body, req.headers["content-type"]);
      } catch {
        return send(400, { error: { message: "mock: bad body" } });
      }

      // POST /v1/checkout/sessions
      if (req.method === "POST" && url.pathname === "/v1/checkout/sessions") {
        if (control.failNextCreates > 0) {
          control.failNextCreates -= 1;
          return send(500, { error: { message: "mock: induced failure" } });
        }
        const priceData = payload.line_items?.[0]?.price_data ?? {};
        const id = `cs_test_${Math.random().toString(36).slice(2, 14)}${Date.now().toString(36)}`;
        const session = {
          id,
          object: "checkout.session",
          status: "open",
          payment_status: "unpaid", // tests flip this to "paid" pre-webhook
          payment_intent: `pi_test_${Math.random().toString(36).slice(2, 14)}${Date.now().toString(36)}`,
          payment_method_types: ["card"],
          amount_total: Number(priceData.unit_amount) || 0, // echo: our server sent it
          currency: priceData.currency ?? "bdt",
          metadata: payload.metadata ?? {},
          client_reference_id: payload.client_reference_id ?? null,
          customer_email: payload.customer_email ?? null,
          success_url: payload.success_url ?? null,
          cancel_url: payload.cancel_url ?? null,
          url: `https://checkout.stripe.com/c/pay/${id}`,
          created: Math.floor(Date.now() / 1000),
        };
        sessions.set(id, session);
        return send(200, session);
      }

      // GET /v1/checkout/sessions/:id (webhook verification + success page)
      const m = url.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)$/);
      if (req.method === "GET" && m) {
        const session = sessions.get(m[1]);
        if (!session) {
          return send(404, { error: { message: "No such checkout session" } });
        }
        return send(200, session);
      }

      // POST /v1/refunds (admin refund flow)
      if (req.method === "POST" && url.pathname === "/v1/refunds") {
        if (control.failNextRefunds > 0) {
          control.failNextRefunds -= 1;
          return send(500, { error: { message: "mock: induced refund failure" } });
        }
        return send(200, {
          id: `re_test_${Math.random().toString(36).slice(2, 14)}`,
          object: "refund",
          payment_intent: payload.payment_intent ?? null,
          amount: Number(payload.amount) || 0,
          currency: "bdt",
          status: "succeeded",
          metadata: payload.metadata ?? {},
          created: Math.floor(Date.now() / 1000),
        });
      }

      return send(404, {
        error: { message: `mock: unhandled ${req.method} ${url.pathname}` },
      });
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  mockStripe = { server, port: server.address().port, sessions, control };
  return mockStripe;
}

function stopMockStripe() {
  if (mockStripe) {
    mockStripe.server.close();
    mockStripe = null;
  }
}

/** Sign a payload exactly like Stripe does (local HMAC - offline). */
function signWebhook(payload, secret = MOCK_WEBHOOK_SECRET) {
  return Stripe.webhooks.generateTestHeaderString({ payload, secret });
}

/* ------------------------------------------------------------------ */
/* Mock Gemini (offline AI endpoint)                                    */
/* ------------------------------------------------------------------ */
/*
 * The @google/genai client is pointed here via GEMINI_BASE_URL
 * (httpOptions.baseUrl), so the whole /api/ai/assistant path runs
 * offline: prompt assembly, system instruction, data digest and error
 * mapping are all exercised for real against local JSON.
 */
let mockGemini = null;

async function startMockGemini() {
  const control = { mode: "ok", failNext: 0, hangNext: 0 };
  const requests = []; // captured bodies, so tests can inspect the prompt

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const url = new URL(req.url, "http://mock");
      const send = (code, obj) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(obj));
      };

      // POST /v1/models/<model>:generateContent
      if (
        req.method === "POST" &&
        /\/models\/[^/]+:generateContent$/.test(url.pathname)
      ) {
        let payload = {};
        try {
          payload = body ? JSON.parse(body) : {};
        } catch {
          return send(400, { error: { message: "mock: bad json" } });
        }
        requests.push(payload);

        if (control.mode === "quota") {
          return send(429, {
            error: { code: 429, message: "RESOURCE_EXHAUSTED: Quota exceeded", status: "RESOURCE_EXHAUSTED" },
          });
        }
        if (control.mode === "server-error") {
          return send(503, { error: { code: 503, message: "overloaded", status: "UNAVAILABLE" } });
        }
        if (control.mode === "bad-request") {
          return send(400, { error: { code: 400, message: "mock: invalid request", status: "INVALID_ARGUMENT" } });
        }
        if (control.mode === "hang") {
          // Record the attempt, then never respond: exercises the server's
          // per-attempt Gemini timeout (the SDK aborts the fetch and the
          // connection closes from the client side).
          return;
        }
        if (control.failNext > 0) {
          control.failNext -= 1;
          return send(500, { error: { message: "mock: induced failure" } });
        }
        if (control.hangNext > 0) {
          // One-shot hang (unlike control.mode = "hang", which sticks):
          // records the attempt, then never responds. Lets a test prove a
          // FAST failure is retried while a TIMEOUT ends the sequence.
          control.hangNext -= 1;
          return;
        }
        return send(200, {
          candidates: [
            {
              content: { role: "model", parts: [{ text: `MOCK REPLY #${requests.length}` }] },
              finishReason: "STOP",
            },
          ],
        });
      }

      return send(404, { error: { message: `mock: unhandled ${req.method} ${url.pathname}` } });
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  mockGemini = { server, port: server.address().port, control, requests };
  return mockGemini;
}

function stopMockGemini() {
  if (mockGemini) {
    mockGemini.server.close();
    mockGemini = null;
  }
}

/* ------------------------------------------------------------------ */
/* Mock ImgBB (offline image uploads)                                  */
/* ------------------------------------------------------------------ */
/*
 * The upload service is pointed here via IMGBB_API_URL, so
 * POST /api/uploads/image runs fully offline: multipart parsing, key
 * attachment, URL/base64 handling and error mapping are all exercised
 * for real against local HTTP. The captured requests record only
 * booleans/previews - the real IMGBB_API_KEY is never stored or printed.
 */
let mockImgBB = null;

function parseMultipartFields(body, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || "");
  if (!match) return {};
  const boundary = `--${(match[1] || match[2]).trim()}`;
  const fields = {};
  for (const part of body.split(boundary)) {
    const chunk = part.replace(/^\r\n/, "").replace(/\r\n$/, "");
    if (!chunk || chunk === "--") continue;
    const sep = chunk.indexOf("\r\n\r\n");
    if (sep === -1) continue;
    const headers = chunk.slice(0, sep);
    const value = chunk.slice(sep + 4).replace(/\r\n$/, "");
    const name = /name="([^"]+)"/i.exec(headers)?.[1];
    if (name) fields[name] = value;
  }
  return fields;
}

async function startMockImgBB() {
  const control = { mode: "ok" };
  const requests = []; // { hadKey, looksBase64, looksUrl, hasName } - no secrets

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const url = new URL(req.url, "http://mock");
      const send = (code, obj) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(obj));
      };

      // POST /1/upload?key=...
      if (req.method === "POST" && url.pathname === "/1/upload") {
        const hadKey = (url.searchParams.get("key") ?? "").length > 0;
        const fields = parseMultipartFields(body, req.headers["content-type"]);
        const image = fields.image ?? "";
        requests.push({
          hadKey,
          looksBase64: /^[A-Za-z0-9+/=]+$/.test(image) && image.length > 16,
          looksUrl: /^https?:\/\//.test(image),
          hasName: typeof fields.name === "string" && fields.name.length > 0,
        });
        if (control.mode === "fail") {
          return send(200, {
            success: false,
            error: { message: "mock: upload rejected" },
          });
        }
        const n = requests.length;
        return send(200, {
          success: true,
          data: {
            url: `https://i.ibb.co/mock-${n}/image.png`,
            display_url: `https://i.ibb.co/mock-${n}/image.png`,
          },
        });
      }

      return send(404, {
        success: false,
        error: { message: `mock: unhandled ${req.method} ${url.pathname}` },
      });
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  mockImgBB = { server, port: server.address().port, requests, control };
  return mockImgBB;
}

function stopMockImgBB() {
  if (mockImgBB) {
    mockImgBB.server.close();
    mockImgBB = null;
  }
}

/* ------------------------------------------------------------------ */
/* Server lifecycle                                                    */
/* ------------------------------------------------------------------ */
let child = null;
const serverLog = [];

async function startServer() {
  child = spawn(process.execPath, ["src/server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      NODE_ENV: "test",
      // Point the Stripe SDK at the local mock (documented override).
      STRIPE_SECRET_KEY: MOCK_STRIPE_KEY,
      STRIPE_WEBHOOK_SECRET: MOCK_WEBHOOK_SECRET,
      STRIPE_API_HOST: "127.0.0.1",
      STRIPE_API_PORT: String(mockStripe.port),
      STRIPE_API_PROTOCOL: "http",
      // Point the Gemini SDK at the local stub (documented baseUrl override).
      GEMINI_API_KEY: "AIzaMockKeyForOfflineTests",
      GEMINI_BASE_URL: `http://127.0.0.1:${mockGemini.port}/`,
      // Short per-attempt Gemini timeout so the "hang" test (mock never
      // responds) finishes in seconds instead of the production 10s/attempt.
      GEMINI_TIMEOUT_MS: "800",
      // Point the ImgBB service at the local stub (documented override).
      IMGBB_API_URL: `http://127.0.0.1:${mockImgBB.port}`,
      // One-click demo login: fake .test.com accounts + test-only passwords
      // created inside this throwaway DB by sectionDemoLogin. Never uses
      // real demo emails or SEED_* credentials.
      DEMO_LOGIN_ENABLED: "true",
      DEMO_ADMIN_EMAIL: "demo.admin@test.com",
      DEMO_OPERATOR_EMAIL: "demo.operator@test.com",
      DEMO_BUYER_EMAIL: "demo.buyer@test.com",
      DEMO_LOGIN_PASSWORD: "SharedDemoPass1",
      // Per-role override: admin must use this password, not the shared one.
      DEMO_ADMIN_PASSWORD: "AdminOnlyDemoPass1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => serverLog.push(String(d)));
  child.stderr.on("data", (d) => serverLog.push(String(d)));

  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server did not become healthy.\n${serverLog.join("")}`);
}

async function stopServer() {
  if (child && !child.killed) {
    child.kill();
    child = null;
  }
}

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */
async function resetDatabase() {
  const db = mongoose.connection.getClient().db();
  await Promise.all(
    ["users", "sessions", "accounts", "verifications", "crops", "batches", "orders", "payments"].map((c) =>
      db.collection(c).deleteMany({})
    )
  );
  return db;
}

async function insertAdmin(db) {
  const now = new Date();
  const res = await db.collection("users").insertOne({
    name: "Test Admin",
    email: "admin@test.com",
    emailVerified: true,
    image: "",
    role: "admin",
    isVerified: false,
    phone: "",
    district: "Dhaka",
    address: "",
    farmName: "",
    createdAt: now,
    updatedAt: now,
  });
  return { id: res.insertedId.toString(), token: signToken("admin@test.com") };
}

async function signUp(payload) {
  return api("POST", "/auth/sign-up/email", { body: payload });
}

/* ------------------------------------------------------------------ */
/* Sections                                                            */
/* ------------------------------------------------------------------ */
async function sectionHealth() {
  console.log("\n[health]");
  const { status, data } = await api("GET", "/health");
  await test("GET /api/health returns 200 with database status", () => {
    assertEq(status, 200, "status");
    assertEq(data.status, "ok", "body.status");
    assertEq(data.database, "connected", "body.database");
  });
}

async function sectionAuth(fixtures) {
  console.log("\n[auth: Better Auth + JWT exchange]");

  await test("sign-up buyer succeeds and returns a session token", async () => {
    const { status, data } = await signUp({
      name: "Test Buyer",
      email: "buyer@test.com",
      password: "Secret1",
      role: "user",
      district: "Dhaka",
      phone: "01711111111",
    });
    assertEq(status, 200, "status");
    assert(typeof data.token === "string" && data.token.length > 10, "session token missing");
    fixtures.buyerSession = data.token;
    fixtures.buyerId = data.user.id;
  });

  await test("sign-up operator requires a farm name", async () => {
    const { status, data } = await signUp({
      name: "No Farm",
      email: "nofarm@test.com",
      password: "Secret1",
      role: "operator",
    });
    assertEq(status, 400, "status");
    assert(String(data.message).includes("Farm name"), `message: ${data.message}`);
  });

  await test("sign-up operator with farm name succeeds", async () => {
    const { status, data } = await signUp({
      name: "Test Operator",
      email: "op@test.com",
      password: "Secret1",
      role: "operator",
      farmName: "Green Fields",
      district: "Rajshahi",
    });
    assertEq(status, 200, "status");
    assertEq(data.user.role, "operator", "role");
    fixtures.operatorSession = data.token;
    fixtures.operatorId = data.user.id;
  });

  await test("weak password is rejected server-side", async () => {
    const { status, data } = await signUp({
      name: "Weak",
      email: "weak@test.com",
      password: "abc",
    });
    assertEq(status, 400, "status");
    assert(String(data.message).toLowerCase().includes("password"), `message: ${data.message}`);
  });

  await test("sign-up with role=admin is stored as role=user (R3)", async () => {
    const { status } = await signUp({
      name: "Evil Admin",
      email: "evil@test.com",
      password: "Secret1",
      role: "admin",
    });
    assertEq(status, 200, "status");
    const db = mongoose.connection.getClient().db();
    const doc = await db.collection("users").findOne({ email: "evil@test.com" });
    assertEq(doc.role, "user", "stored role");
    assertEq(doc.isVerified, false, "stored isVerified");
  });

  await test("sign-up stores address + profile image and they survive the exchange", async () => {
    // The signup form uploads the avatar first (POST /uploads/image), then
    // sends the ImgBB URL + address in the sign-up payload.
    const avatarUrl = "https://i.ibb.co/signup-avatar/test.png";
    const { status, data } = await signUp({
      name: "Profile Pic",
      email: "pic@test.com",
      password: "Secret1",
      role: "user",
      district: "Dhaka",
      phone: "01733333333",
      address: "7 Lake Road, Dhanmondi, Dhaka",
      image: avatarUrl,
    });
    assertEq(status, 200, "status");

    // Stored server-side (Better Auth writes the users collection directly).
    const db = mongoose.connection.getClient().db();
    const doc = await db.collection("users").findOne({ email: "pic@test.com" });
    assertEq(doc.address, "7 Lake Road, Dhanmondi, Dhaka", "stored address");
    assertEq(doc.image, avatarUrl, "stored image URL");

    // And visible through the client's real read path: exchange -> GET /profile.
    const ex = await api("POST", "/auth/token", { token: data.token });
    assertEq(ex.status, 200, "exchange status");
    const prof = await api("GET", "/profile", { token: ex.data.token });
    assertEq(prof.status, 200, "profile status");
    assertEq(prof.data.user.address, "7 Lake Road, Dhanmondi, Dhaka", "profile address");
    assertEq(prof.data.user.image, avatarUrl, "profile image");
  });

  await test("Google social sign-in returns the Google authorize URL (offline)", async () => {
    // Redirect branch: Better Auth builds the URL without any network I/O,
    // so this stays fully offline. The browser would navigate to it; the
    // ID-token branch is exercised by the client (see signInWithGoogle).
    const { status, data } = await api("POST", "/auth/sign-in/social", {
      body: { provider: "google", callbackURL: "http://localhost:3000/login" },
    });
    assertEq(status, 200, "status");
    assertEq(data.redirect, true, "redirect flag");
    const raw = String(data.url);
    // redirect_uri arrives URL-encoded (http%3A%2F%2F...); decode for checks.
    const url = decodeURIComponent(raw);
    assert(url.includes("accounts.google.com"), `google host: ${url}`);
    assert(url.includes("client_id="), "client_id present");
    assert(url.includes("/api/auth/callback/google"), `callback path: ${url}`);
    if (env.GOOGLE_CLIENT_SECRET) {
      assert(
        !raw.includes(env.GOOGLE_CLIENT_SECRET) && !url.includes(env.GOOGLE_CLIENT_SECRET),
        "client secret never in a URL"
      );
    }
  });

  await test("social sign-in with an unconfigured provider is 404", async () => {
    const { status, data } = await api("POST", "/auth/sign-in/social", {
      body: { provider: "not-configured-provider" },
    });
    assertEq(status, 404, "status");
    assert(typeof data.message === "string" && data.message.length > 0, "message present");
  });

  await test("POST /auth/token exchanges a session for our JWT", async () => {
    const { status, data } = await api("POST", "/auth/token", { token: fixtures.buyerSession });
    assertEq(status, 200, "status");
    assert(data.token, "jwt missing");
    assertEq(data.user.email, "buyer@test.com", "user.email");
    assert(data.user._id, "_id missing (client contract)");
    fixtures.buyerJwt = data.token;
  });

  await test("POST /auth/token without credentials is 401", async () => {
    const { status } = await api("POST", "/auth/token");
    assertEq(status, 401, "status");
  });

  await test("POST /auth/token with a garbage token is 401", async () => {
    const { status } = await api("POST", "/auth/token", { token: "not-a-session" });
    assertEq(status, 401, "status");
  });

  await test("operator session exchanges too", async () => {
    const { status, data } = await api("POST", "/auth/token", { token: fixtures.operatorSession });
    assertEq(status, 200, "status");
    fixtures.operatorJwt = data.token;
  });

  await test("Better Auth sign-in works with the password", async () => {
    const { status, data } = await api("POST", "/auth/sign-in/email", {
      body: { email: "op@test.com", password: "Secret1" },
    });
    assertEq(status, 200, "status");
    assert(data.token, "session token missing");
  });

  await test("Better Auth /user/update cannot escalate role (403)", async () => {
    const { status } = await api("POST", "/auth/update-user", {
      token: fixtures.operatorSession,
      body: { role: "admin" },
    });
    assertEq(status, 403, "status");
    const db = mongoose.connection.getClient().db();
    const doc = await db.collection("users").findOne({ email: "op@test.com" });
    assertEq(doc.role, "operator", "stored role after escalation attempt");
  });

  await test("Better Auth /user/update cannot set isVerified (400)", async () => {
    const { status } = await api("POST", "/auth/update-user", {
      token: fixtures.operatorSession,
      body: { isVerified: true },
    });
    assertEq(status, 400, "status");
  });
}

async function sectionProfile(fixtures) {
  console.log("\n[profile]");

  await test("GET /profile without a token is 401", async () => {
    const { status } = await api("GET", "/profile");
    assertEq(status, 401, "status");
  });

  await test("GET /profile with a garbage token is 401", async () => {
    const { status } = await api("GET", "/profile", { token: "garbage" });
    assertEq(status, 401, "status");
  });

  await test("GET /profile returns the caller's own data", async () => {
    const { status, data } = await api("GET", "/profile", { token: fixtures.buyerJwt });
    assertEq(status, 200, "status");
    assertEq(data.user.email, "buyer@test.com", "email");
    assertEq(data.user.role, "user", "role");
    assert(data.user._id, "_id missing");
  });

  await test("PATCH /profile updates whitelisted fields", async () => {
    const { status, data } = await api("PATCH", "/profile", {
      token: fixtures.buyerJwt,
      body: { name: "Renamed Buyer", district: "Rajshahi", phone: "01722222222" },
    });
    assertEq(status, 200, "status");
    assertEq(data.user.name, "Renamed Buyer", "name");
    assertEq(data.user.district, "Rajshahi", "district");
  });

  await test("PATCH /profile rejects an unknown district", async () => {
    const { status, data } = await api("PATCH", "/profile", {
      token: fixtures.buyerJwt,
      body: { district: "Nowhere" },
    });
    assertEq(status, 400, "status");
    assert(String(data.message).includes("district"), `message: ${data.message}`);
  });

  await test("PATCH /profile updates the profile image URL", async () => {
    const avatarUrl = "https://i.ibb.co/profile-avatar/new.png";
    const { status, data } = await api("PATCH", "/profile", {
      token: fixtures.buyerJwt,
      body: { image: avatarUrl },
    });
    assertEq(status, 200, "status");
    assertEq(data.user.image, avatarUrl, "image in response");
    const db = mongoose.connection.getClient().db();
    const doc = await db.collection("users").findOne({ email: "buyer@test.com" });
    assertEq(doc.image, avatarUrl, "image in DB");
  });

  await test("PATCH /profile rejects a non-URL image", async () => {
    const { status, data } = await api("PATCH", "/profile", {
      token: fixtures.buyerJwt,
      body: { image: "not-a-url" },
    });
    assertEq(status, 400, "status");
    assert(String(data.message).toLowerCase().includes("image"), `message: ${data.message}`);
  });

  await test("PATCH /profile can never touch role/isVerified (R3)", async () => {
    const { status } = await api("PATCH", "/profile", {
      token: fixtures.buyerJwt,
      body: { role: "admin", isVerified: true },
    });
    assertEq(status, 400, "status (nothing whitelisted to update)");
    const db = mongoose.connection.getClient().db();
    const doc = await db.collection("users").findOne({ email: "buyer@test.com" });
    assertEq(doc.role, "user", "role in DB");
    assertEq(doc.isVerified, false, "isVerified in DB");
  });

  await test("PATCH /profile ignores role when mixed with valid fields", async () => {
    const { status, data } = await api("PATCH", "/profile", {
      token: fixtures.buyerJwt,
      body: { name: "Renamed Buyer", role: "admin" },
    });
    assertEq(status, 200, "status");
    assertEq(data.user.role, "user", "role in response");
    const db = mongoose.connection.getClient().db();
    assertEq((await db.collection("users").findOne({ email: "buyer@test.com" })).role, "user", "role in DB");
  });

  await test("profile updates only affect the caller (no cross-user writes)", async () => {
    const before = await mongoose.connection
      .getClient().db().collection("users").findOne({ email: "op@test.com" });
    await api("PATCH", "/profile", {
      token: fixtures.buyerJwt,
      body: { address: "12 Buyer Lane" },
    });
    const after = await mongoose.connection
      .getClient().db().collection("users").findOne({ email: "op@test.com" });
    assertEq(String(after.name ?? ""), String(before.name ?? ""), "operator name unchanged");
    assertEq(String(after.address ?? ""), String(before.address ?? ""), "operator address unchanged");
  });
}

async function sectionUploads(fixtures) {
  console.log("\n[uploads: ImgBB image host]");

  await test("POST /uploads/image uploads a data URL and returns the hosted URL", async () => {
    const before = mockImgBB.requests.length;
    const image = `data:image/png;base64,${Buffer.from("fake-png-bytes").toString("base64")}`;
    const { status, data } = await api("POST", "/uploads/image", { body: { image } });
    assertEq(status, 200, "status");
    assertEq(data.success, true, "success shape");
    assert(String(data.url).startsWith("https://i.ibb.co/"), `url: ${data.url}`);
    assertEq(mockImgBB.requests.length, before + 1, "exactly one call to ImgBB");
    const last = mockImgBB.requests[mockImgBB.requests.length - 1];
    assertEq(last.hadKey, true, "IMGBB_API_KEY attached to the outbound request");
    assertEq(last.looksBase64, true, "base64 payload forwarded");
    // The key must never appear in anything the client can read.
    assert(
      !JSON.stringify(data).includes(env.IMGBB_API_KEY),
      "ImgBB key not exposed in the response"
    );
  });

  await test("POST /uploads/image accepts an https URL (ImgBB fetches it)", async () => {
    const { status, data } = await api("POST", "/uploads/image", {
      body: { image: "https://example.com/harvest.jpg" },
    });
    assertEq(status, 200, "status");
    assert(String(data.url).startsWith("https://i.ibb.co/"), `url: ${data.url}`);
    const last = mockImgBB.requests[mockImgBB.requests.length - 1];
    assertEq(last.looksUrl, true, "URL forwarded as-is");
  });

  await test("POST /uploads/image rejects a non-image data URL (400)", async () => {
    const image = `data:text/plain;base64,${Buffer.from("hi").toString("base64")}`;
    const { status, data } = await api("POST", "/uploads/image", { body: { image } });
    assertEq(status, 400, "status");
    assert(String(data.message).toLowerCase().includes("image"), `message: ${data.message}`);
  });

  await test("POST /uploads/image without an image is 400", async () => {
    const { status, data } = await api("POST", "/uploads/image", { body: {} });
    assertEq(status, 400, "status");
    assert(String(data.message).toLowerCase().includes("image"), `message: ${data.message}`);
  });

  await test("POST /uploads/image maps an ImgBB failure to a friendly 502", async () => {
    mockImgBB.control.mode = "fail";
    try {
      const { status, data } = await api("POST", "/uploads/image", {
        body: { image: "https://example.com/x.jpg" },
      });
      assertEq(status, 502, "status");
      assert(String(data.message).includes("try again"), `message: ${data.message}`);
    } finally {
      mockImgBB.control.mode = "ok";
    }
  });
}

async function sectionAdminUsers(fixtures) {
  console.log("\n[admin user management]");

  await test("setup: admin account + JWT", async () => {
    const db = mongoose.connection.getClient().db();
    const admin = await insertAdmin(db);
    fixtures.adminJwt = admin.token;
    fixtures.adminId = admin.id;
  });

  await test("GET /admin/users is 403 for a buyer", async () => {
    const { status } = await api("GET", "/admin/users", { token: fixtures.buyerJwt });
    assertEq(status, 403, "status");
  });

  await test("GET /admin/users is 403 for an operator", async () => {
    const { status } = await api("GET", "/admin/users", { token: fixtures.operatorJwt });
    assertEq(status, 403, "status");
  });

  await test("GET /admin/users is 401 without a token", async () => {
    const { status } = await api("GET", "/admin/users");
    assertEq(status, 401, "status");
  });

  await test("GET /admin/users returns all accounts for the admin", async () => {
    const { status, data } = await api("GET", "/admin/users", { token: fixtures.adminJwt });
    assertEq(status, 200, "status");
    const emails = data.users.map((u) => u.email);
    for (const e of ["admin@test.com", "buyer@test.com", "op@test.com", "evil@test.com"]) {
      assert(emails.includes(e), `missing ${e} in ${emails.join(",")}`);
    }
    // Never leak auth infrastructure.
    const sample = data.users[0];
    assert(!("password" in sample), "password leaked");
    assert(!("sessions" in sample), "sessions leaked");
  });

  await test("GET /admin/users?role=operator filters correctly", async () => {
    const { status, data } = await api("GET", "/admin/users?role=operator", { token: fixtures.adminJwt });
    assertEq(status, 200, "status");
    assert(data.users.length >= 1, "expected at least one operator");
    assert(data.users.every((u) => u.role === "operator"), "non-operator in filtered list");
  });

  await test("GET /admin/users?role=bogus is 400", async () => {
    const { status } = await api("GET", "/admin/users?role=bogus", { token: fixtures.adminJwt });
    assertEq(status, 400, "status");
  });

  await test("PATCH /admin/users/:id/verify verifies an operator", async () => {
    const { status, data } = await api("PATCH", `/admin/users/${fixtures.operatorId}/verify`, {
      token: fixtures.adminJwt,
      body: { isVerified: true },
    });
    assertEq(status, 200, "status");
    assertEq(data.user.isVerified, true, "response isVerified");
    const db = mongoose.connection.getClient().db();
    const doc = await db.collection("users").findOne({ email: "op@test.com" });
    assertEq(doc.isVerified, true, "DB isVerified");
  });

  await test("PATCH /admin/users/:id/verify refuses non-operators", async () => {
    const { status, data } = await api("PATCH", `/admin/users/${fixtures.buyerId}/verify`, {
      token: fixtures.adminJwt,
      body: { isVerified: true },
    });
    assertEq(status, 400, "status");
    assert(String(data.message).includes("operator"), `message: ${data.message}`);
  });

  await test("PATCH /admin/users/:id/verify rejects a malformed id", async () => {
    const { status } = await api("PATCH", "/admin/users/not-an-id/verify", {
      token: fixtures.adminJwt,
      body: { isVerified: true },
    });
    assertEq(status, 400, "status");
  });

  await test("PATCH /admin/users/:id/verify is 403 for an operator", async () => {
    const { status } = await api("PATCH", `/admin/users/${fixtures.adminId}/verify`, {
      token: fixtures.operatorJwt,
      body: { isVerified: false },
    });
    assertEq(status, 403, "status");
  });

  await test("PATCH /admin/users/:id/verify requires a boolean", async () => {
    const { status } = await api("PATCH", `/admin/users/${fixtures.operatorId}/verify`, {
      token: fixtures.adminJwt,
      body: { isVerified: "yes" },
    });
    assertEq(status, 400, "status");
  });
}

async function sectionCrops(fixtures) {
  console.log("\n[crops: admin master data]");

  await test("GET /crops is public (no token)", async () => {
    const { status, data } = await api("GET", "/crops");
    assertEq(status, 200, "status");
    assert(Array.isArray(data.crops), "crops array missing");
  });

  await test("POST /crops without a token is 401", async () => {
    const { status } = await api("POST", "/crops", { body: { name: "X Mango", category: "Fruit" } });
    assertEq(status, 401, "status");
  });

  await test("POST /crops with a buyer JWT is 403", async () => {
    const { status } = await api("POST", "/crops", {
      token: fixtures.buyerJwt,
      body: { name: "X Mango", category: "Fruit" },
    });
    assertEq(status, 403, "status");
  });

  await test("POST /crops creates master data (admin)", async () => {
    const { status, data } = await api("POST", "/crops", {
      token: fixtures.adminJwt,
      body: {
        name: "Himsagar Mango",
        category: "Fruit",
        image: "/images/mango.jpg",
        season: "May - June",
        description: "Fibreless aromatic mango",
      },
    });
    assertEq(status, 201, "status");
    assertEq(data.crop.name, "Himsagar Mango", "name");
    assertEq(data.crop.isActive, true, "isActive default");
    fixtures.mangoId = data.crop._id;
  });

  await test("duplicate crop name is 409", async () => {
    const { status, data } = await api("POST", "/crops", {
      token: fixtures.adminJwt,
      body: { name: "Himsagar Mango", category: "Fruit" },
    });
    assertEq(status, 409, "status");
    assert(String(data.message).includes("already exists"), `message: ${data.message}`);
  });

  await test("invalid category is 400", async () => {
    const { status, data } = await api("POST", "/crops", {
      token: fixtures.adminJwt,
      body: { name: "Mystery Crop", category: "Candy" },
    });
    assertEq(status, 400, "status");
    assert(String(data.message).toLowerCase().includes("category"), `message: ${data.message}`);
  });

  await test("PATCH /crops/:id deactivates a crop", async () => {
    const { status, data } = await api("PATCH", `/crops/${fixtures.mangoId}`, {
      token: fixtures.adminJwt,
      body: { isActive: false },
    });
    assertEq(status, 200, "status");
    assertEq(data.crop.isActive, false, "isActive");
  });

  await test("GET /crops?active=true hides inactive crops", async () => {
    const { status, data } = await api("GET", "/crops?active=true");
    assertEq(status, 200, "status");
    assert(!data.crops.some((c) => c._id === fixtures.mangoId), "inactive crop leaked");
  });

  await test("GET /crops?active=false shows only inactive crops", async () => {
    const { status, data } = await api("GET", "/crops?active=false");
    assertEq(status, 200, "status");
    assert(data.crops.some((c) => c._id === fixtures.mangoId), "inactive crop missing");
    assert(data.crops.every((c) => c.isActive === false), "active crop leaked");
  });

  await test("GET /crops?active=bogus is 400", async () => {
    const { status } = await api("GET", "/crops?active=maybe");
    assertEq(status, 400, "status");
  });

  await test("PATCH /crops/:id with a malformed id is 400", async () => {
    const { status } = await api("PATCH", "/crops/nope", {
      token: fixtures.adminJwt,
      body: { season: "Winter" },
    });
    assertEq(status, 400, "status");
  });

  await test("PATCH /crops/:id with a buyer JWT is 403", async () => {
    const { status } = await api("PATCH", `/crops/${fixtures.mangoId}`, {
      token: fixtures.buyerJwt,
      body: { season: "Winter" },
    });
    assertEq(status, 403, "status");
  });

  await test("DELETE unused crop succeeds (admin)", async () => {
    const make = await api("POST", "/crops", {
      token: fixtures.adminJwt,
      body: { name: "Disposable Gourd", category: "Vegetable" },
    });
    assertEq(make.status, 201, "create status");
    const { status, data } = await api("DELETE", `/crops/${make.data.crop._id}`, {
      token: fixtures.adminJwt,
    });
    assertEq(status, 200, "status");
    assertEq(data.deleted, true, "deleted flag");
  });

  await test("DELETE crop used by a batch is refused (409)", async () => {
    const db = mongoose.connection.getClient().db();
    const now = new Date();
    const { insertedId } = await db.collection("batches").insertOne({
      cropId: new mongoose.Types.ObjectId(fixtures.mangoId),
      cropName: "Himsagar Mango",
      category: "Fruit",
      title: "Existing batch",
      description: "",
      image: "",
      district: "Rajshahi",
      harvestDate: now,
      totalKg: 100,
      availableKg: 100,
      pricePerKg: 120,
      minOrderKg: 5,
      deliveryCharge: 50,
      status: "open",
      operatorName: "Test Operator",
      operatorEmail: "op@test.com",
      farmName: "Green Fields",
      createdAt: now,
      updatedAt: now,
    });
    fixtures.strayBatchId = String(insertedId);

    const { status, data } = await api("DELETE", `/crops/${fixtures.mangoId}`, {
      token: fixtures.adminJwt,
    });
    assertEq(status, 409, "status");
    assert(String(data.message).includes("deactivate"), `message: ${data.message}`);

    // keep later sections deterministic
    await db.collection("batches").deleteOne({ _id: insertedId });
  });

  await test("DELETE nonexistent crop is 404", async () => {
    const { status } = await api("DELETE", "/crops/000000000000000000000000", {
      token: fixtures.adminJwt,
    });
    assertEq(status, 404, "status");
  });
}

async function insertOrder(db, overrides = {}) {
  const now = new Date();
  const doc = {
    batchTitle: overrides.batchTitle ?? "Test batch",
    cropName: overrides.cropName ?? "Himsagar Mango",
    image: "",
    harvestDate: now,
    operatorEmail: overrides.operatorEmail ?? "op@test.com",
    farmName: "Green Fields",
    buyerName: "Test Buyer",
    buyerEmail: overrides.buyerEmail ?? "buyer@test.com",
    buyerPhone: "01711111111",
    deliveryAddress: "12 Road",
    deliveryDistrict: "Dhaka",
    quantityKg: overrides.quantityKg ?? 40,
    pricePerKg: 120,
    deliveryCharge: 50,
    totalAmount: overrides.totalAmount ?? 4850,
    status: overrides.status ?? "confirmed",
    paymentStatus: overrides.paymentStatus ?? "paid",
    tranId: `KH-TEST-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    createdAt: now,
    updatedAt: now,
    ...overrides,
    // always an ObjectId, even though the caller passes a string id
    batchId: new mongoose.Types.ObjectId(overrides.batchId),
  };
  const { insertedId } = await db.collection("orders").insertOne(doc);
  return String(insertedId);
}

async function sectionBatches(fixtures) {
  console.log("\n[batches: operator management + public list]");
  const db = mongoose.connection.getClient().db();
  const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();

  // Setup: an ACTIVE crop (mango was deactivated in the crop section) and
  // a second, UNVERIFIED operator for the permission matrix.
  await test("setup: active crop + unverified operator", async () => {
    const crop = await api("POST", "/crops", {
      token: fixtures.adminJwt,
      body: { name: "Aman Paddy", category: "Rice & Grain", season: "Oct - Dec" },
    });
    assertEq(crop.status, 201, "crop create");
    fixtures.batchCropId = crop.data.crop._id;

    const signup = await signUp({
      name: "Unverified Op",
      email: "op2@test.com",
      password: "Secret1",
      role: "operator",
      farmName: "Second Farm",
    });
    assertEq(signup.status, 200, "op2 sign-up");
    const ex = await api("POST", "/auth/token", { token: signup.data.token });
    assertEq(ex.status, 200, "op2 exchange");
    fixtures.op2Jwt = ex.data.token;
    fixtures.op2Id = signup.data.user.id;
  });

  await test("POST /batches without a token is 401", async () => {
    const { status } = await api("POST", "/batches", { body: { title: "X" } });
    assertEq(status, 401, "status");
  });

  await test("POST /batches with a buyer JWT is 403", async () => {
    const { status, data } = await api("POST", "/batches", {
      token: fixtures.buyerJwt,
      body: { title: "X" },
    });
    assertEq(status, 403, "status");
    assert(String(data.message).includes("Operator"), `message: ${data.message}`);
  });

  await test("POST /batches with an UNVERIFIED operator is 403 (gate)", async () => {
    const { status, data } = await api("POST", "/batches", {
      token: fixtures.op2Jwt,
      body: { cropId: fixtures.batchCropId, title: "Should fail", district: "Dhaka", harvestDate: futureDate, totalKg: 10, pricePerKg: 10, minOrderKg: 1 },
    });
    assertEq(status, 403, "status");
    assert(String(data.message).toLowerCase().includes("verification"), `message: ${data.message}`);
  });

  // op2 must pass the verification gate from here on, so later non-owner
  // tests exercise the OWNERSHIP rule (403 "own batches") instead of the
  // verification gate.
  await test("setup: admin verifies op2 for ownership tests", async () => {
    const { status, data } = await api("PATCH", `/admin/users/${fixtures.op2Id}/verify`, {
      token: fixtures.adminJwt,
      body: { isVerified: true },
    });
    assertEq(status, 200, "status");
    assertEq(data.user.isVerified, true, "isVerified");
  });

  await test("POST /batches creates an open batch for the verified operator", async () => {
    const { status, data } = await api("POST", "/batches", {
      token: fixtures.operatorJwt,
      body: {
        cropId: fixtures.batchCropId,
        title: "Rajshahi Aman Paddy, early harvest",
        description: "First-cut paddy",
        district: "Rajshahi",
        harvestDate: futureDate,
        totalKg: 100,
        pricePerKg: 120,
        minOrderKg: 5,
        deliveryCharge: 50,
        // spoof attempt - must be ignored (R3)
        operatorEmail: "attacker@evil.com",
        operatorName: "Hacker",
        availableKg: 1,
        status: "delivered",
      },
    });
    assertEq(status, 201, "status");
    assertEq(data.batch.status, "open", "status forced to open");
    assertEq(data.batch.availableKg, 100, "availableKg = totalKg");
    assertEq(data.batch.operatorEmail, "op@test.com", "operatorEmail from token, not body");
    assertEq(data.batch.operatorName, "Test Operator", "operatorName from account");
    assertEq(data.batch.cropName, "Aman Paddy", "denormalized cropName");
    fixtures.batch1Id = data.batch._id;
  });

  await test("POST /batches with a second batch enables sort checks", async () => {
    const { status, data } = await api("POST", "/batches", {
      token: fixtures.operatorJwt,
      body: {
        cropId: fixtures.batchCropId,
        title: "Bogura Wheat offer",
        district: "Bogura",
        harvestDate: futureDate,
        totalKg: 50,
        pricePerKg: 80,
        minOrderKg: 10,
      },
    });
    assertEq(status, 201, "status");
    fixtures.batch2Id = data.batch._id;
  });

  await test("POST /batches rejects an inactive crop", async () => {
    const { status } = await api("POST", "/batches", {
      token: fixtures.operatorJwt,
      body: { cropId: fixtures.mangoId, title: "Mango batch", district: "Rajshahi", harvestDate: futureDate, totalKg: 10, pricePerKg: 10, minOrderKg: 1 },
    });
    assertEq(status, 400, "status");
  });

  await test("POST /batches rejects an unknown crop (404)", async () => {
    const { status } = await api("POST", "/batches", {
      token: fixtures.operatorJwt,
      body: { cropId: "000000000000000000000000", title: "Ghost batch", district: "Rajshahi", harvestDate: futureDate, totalKg: 10, pricePerKg: 10, minOrderKg: 1 },
    });
    assertEq(status, 404, "status");
  });

  await test("POST /batches rejects a past harvest date", async () => {
    const { status } = await api("POST", "/batches", {
      token: fixtures.operatorJwt,
      body: { cropId: fixtures.batchCropId, title: "Old harvest", district: "Rajshahi", harvestDate: "2020-01-01", totalKg: 10, pricePerKg: 10, minOrderKg: 1 },
    });
    assertEq(status, 400, "status");
  });

  await test("POST /batches rejects minOrderKg > totalKg", async () => {
    const { status } = await api("POST", "/batches", {
      token: fixtures.operatorJwt,
      body: { cropId: fixtures.batchCropId, title: "Bad limits", district: "Rajshahi", harvestDate: futureDate, totalKg: 5, pricePerKg: 10, minOrderKg: 50 },
    });
    assertEq(status, 400, "status");
  });

  await test("POST /batches rejects an unknown district", async () => {
    const { status } = await api("POST", "/batches", {
      token: fixtures.operatorJwt,
      body: { cropId: fixtures.batchCropId, title: "Nowhere batch", district: "Atlantis", harvestDate: futureDate, totalKg: 10, pricePerKg: 10, minOrderKg: 1 },
    });
    assertEq(status, 400, "status");
  });

  await test("GET /batches returns open batches with pagination shape", async () => {
    const { status, data } = await api("GET", "/batches");
    assertEq(status, 200, "status");
    assert(Array.isArray(data.batches), "batches array");
    assert(typeof data.total === "number", "total");
    assertEq(data.page, 1, "page default");
    assertEq(data.limit, undefined, "limit not echoed"); // shape: batches,total,page,totalPages
    assert(typeof data.totalPages === "number", "totalPages");
    assert(data.batches.every((b) => b.status === "open"), "non-open batch leaked to the public");
    assert(data.batches.some((b) => b._id === fixtures.batch1Id), "batch1 missing");
  });

  await test("GET /batches?sort=price-asc sorts by price", async () => {
    const { data } = await api("GET", "/batches?sort=price-asc");
    const prices = data.batches.map((b) => b.pricePerKg);
    const sorted = [...prices].sort((a, b) => a - b);
    assertEq(JSON.stringify(prices), JSON.stringify(sorted), "order");
  });

  await test("GET /batches rejects a bogus sort", async () => {
    const { status } = await api("GET", "/batches?sort=cheapest");
    assertEq(status, 400, "status");
  });

  await test("GET /batches rejects a bogus category", async () => {
    const { status } = await api("GET", "/batches?category=Candy");
    assertEq(status, 400, "status");
  });

  await test("GET /batches rejects a bogus district", async () => {
    const { status } = await api("GET", "/batches?district=Atlantis");
    assertEq(status, 400, "status");
  });

  await test("GET /batches?search= filters title/cropName", async () => {
    const { data } = await api("GET", "/batches?search=wheat");
    assertEq(data.batches.length, 1, "matches");
    assertEq(data.batches[0]._id, fixtures.batch2Id, "batch2 matched");
  });

  await test("GET /batches?limit=1&page=2 paginates", async () => {
    const { data } = await api("GET", "/batches?limit=1&page=2");
    assertEq(data.page, 2, "page");
    assert(data.batches.length <= 1, "page size respected");
    assert(data.totalPages >= data.total, "totalPages = ceil(total/limit)");
  });

  await test("GET /batches/:id returns details; bad id 400; unknown id 404", async () => {
    let r = await api("GET", `/batches/${fixtures.batch1Id}`);
    assertEq(r.status, 200, "found status");
    assertEq(r.data.batch.title, "Rajshahi Aman Paddy, early harvest", "title");
    r = await api("GET", "/batches/not-an-id");
    assertEq(r.status, 400, "malformed id");
    r = await api("GET", "/batches/000000000000000000000000");
    assertEq(r.status, 404, "unknown id");
  });

  await test("GET /batches/mine lists only the caller's batches", async () => {
    const { status, data } = await api("GET", "/batches/mine", { token: fixtures.operatorJwt });
    assertEq(status, 200, "status");
    assert(data.batches.length >= 2, "own batches missing");
    assert(data.batches.every((b) => b.operatorEmail === "op@test.com"), "foreign batch leaked");
  });

  await test("GET /batches/mine requires an operator token", async () => {
    assertEq((await api("GET", "/batches/mine")).status, 401, "no token");
    assertEq((await api("GET", "/batches/mine", { token: fixtures.buyerJwt })).status, 403, "buyer");
  });

  await test("PATCH /batches/:id by a non-owner operator is 403", async () => {
    const { status, data } = await api("PATCH", `/batches/${fixtures.batch1Id}`, {
      token: fixtures.op2Jwt,
      body: { title: "Hijacked title" },
    });
    assertEq(status, 403, "status");
    assert(String(data.message).includes("own"), `message: ${data.message}`);
  });

  await test("PATCH /batches/:id by the owner updates whitelisted fields", async () => {
    const { status, data } = await api("PATCH", `/batches/${fixtures.batch1Id}`, {
      token: fixtures.operatorJwt,
      body: { title: "Rajshahi Aman Paddy, prime harvest", deliveryCharge: 75, operatorEmail: "attacker@evil.com" },
    });
    assertEq(status, 200, "status");
    assertEq(data.batch.title, "Rajshahi Aman Paddy, prime harvest", "title");
    assertEq(data.batch.deliveryCharge, 75, "deliveryCharge");
    assertEq(data.batch.operatorEmail, "op@test.com", "ownership not transferable");
  });

  await test("PATCH /batches/:id cannot drop totalKg below sold kg", async () => {
    // simulate a verified payment that consumed 40 kg (webhook does this)
    await db.collection("batches").updateOne(
      { _id: new mongoose.Types.ObjectId(fixtures.batch1Id) },
      { $inc: { availableKg: -40 } }
    );
    const { status, data } = await api("PATCH", `/batches/${fixtures.batch1Id}`, {
      token: fixtures.operatorJwt,
      body: { totalKg: 30 },
    });
    assertEq(status, 400, "status");
    assert(String(data.message).includes("already sold"), `message: ${data.message}`);
  });

  await test("PATCH /batches/:id raising totalKg keeps sold kg intact", async () => {
    const { status, data } = await api("PATCH", `/batches/${fixtures.batch1Id}`, {
      token: fixtures.operatorJwt,
      body: { totalKg: 150 },
    });
    assertEq(status, 200, "status");
    assertEq(data.batch.totalKg, 150, "totalKg");
    assertEq(data.batch.availableKg, 110, "availableKg = 150 - 40 sold");
  });

  await test("PATCH /batches/:id with an empty payload is 400", async () => {
    const { status } = await api("PATCH", `/batches/${fixtures.batch1Id}`, {
      token: fixtures.operatorJwt,
      body: { operatorEmail: "attacker@evil.com" },
    });
    assertEq(status, 400, "status");
  });

  await test("status: invalid transition open->delivered is 400", async () => {
    const { status } = await api("PATCH", `/batches/${fixtures.batch1Id}/status`, {
      token: fixtures.operatorJwt,
      body: { status: "delivered" },
    });
    assertEq(status, 400, "status");
  });

  await test("status: open->dispatched syncs confirmed orders", async () => {
    const orderId = await insertOrder(db, { batchId: fixtures.batch1Id, status: "confirmed", paymentStatus: "paid" });
    fixtures.order1Id = orderId;

    const { status } = await api("PATCH", `/batches/${fixtures.batch1Id}/status`, {
      token: fixtures.operatorJwt,
      body: { status: "dispatched" },
    });
    assertEq(status, 200, "status");
    const o = await db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(orderId) });
    assertEq(o.status, "dispatched", "order synced to dispatched");
  });

  await test("status: dispatched->delivered syncs dispatched orders", async () => {
    const { status, data } = await api("PATCH", `/batches/${fixtures.batch1Id}/status`, {
      token: fixtures.operatorJwt,
      body: { status: "delivered" },
    });
    assertEq(status, 200, "status");
    assertEq(data.batch.status, "delivered", "batch status");
    const o = await db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(fixtures.order1Id) });
    assertEq(o.status, "delivered", "order synced to delivered");
  });

  await test("status: delivered is final (400 on any further change)", async () => {
    const { status } = await api("PATCH", `/batches/${fixtures.batch1Id}/status`, {
      token: fixtures.operatorJwt,
      body: { status: "cancelled" },
    });
    assertEq(status, 400, "status");
  });

  await test("edit after leaving open is 409", async () => {
    const { status } = await api("PATCH", `/batches/${fixtures.batch1Id}`, {
      token: fixtures.operatorJwt,
      body: { title: "Too late" },
    });
    assertEq(status, 409, "status");
  });

  await test("status: open->cancelled cancels orders + refund_pending for paid", async () => {
    const orderId = await insertOrder(db, { batchId: fixtures.batch2Id, status: "confirmed", paymentStatus: "paid" });
    const { status } = await api("PATCH", `/batches/${fixtures.batch2Id}/status`, {
      token: fixtures.operatorJwt,
      body: { status: "cancelled" },
    });
    assertEq(status, 200, "status");
    const o = await db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(orderId) });
    assertEq(o.status, "cancelled", "order cancelled");
    assertEq(o.paymentStatus, "refund_pending", "paid order enters refund flow");
  });

  await test("status changes by a non-owner are 403", async () => {
    const { status } = await api("PATCH", `/batches/${fixtures.batch1Id}/status`, {
      token: fixtures.op2Jwt,
      body: { status: "cancelled" },
    });
    assertEq(status, 403, "status");
  });

  await test("DELETE blocked while active orders exist (409)", async () => {
    const { status, data } = await api("DELETE", `/batches/${fixtures.batch1Id}`, {
      token: fixtures.operatorJwt,
    });
    assertEq(status, 409, "status");
    assert(String(data.message).includes("active order"), `message: ${data.message}`);
  });

  await test("DELETE allowed with only non-active orders", async () => {
    const create = await api("POST", "/batches", {
      token: fixtures.operatorJwt,
      body: { cropId: fixtures.batchCropId, title: "Disposable batch", district: "Dhaka", harvestDate: futureDate, totalKg: 20, pricePerKg: 90, minOrderKg: 5 },
    });
    assertEq(create.status, 201, "create");
    await insertOrder(db, { batchId: create.data.batch._id, status: "pending", paymentStatus: "unpaid", quantityKg: 5, totalAmount: 450 });

    const { status, data } = await api("DELETE", `/batches/${create.data.batch._id}`, {
      token: fixtures.operatorJwt,
    });
    assertEq(status, 200, "status");
    assertEq(data.deleted, true, "deleted flag");
  });

  await test("DELETE by a non-owner is 403; unknown id 404", async () => {
    let r = await api("DELETE", `/batches/${fixtures.batch1Id}`, { token: fixtures.op2Jwt });
    assertEq(r.status, 403, "non-owner");
    r = await api("DELETE", "/batches/000000000000000000000000", { token: fixtures.operatorJwt });
    assertEq(r.status, 404, "unknown");
  });

  await test("GET /batches/:id/orders - owner only, with summary", async () => {
    let r = await api("GET", `/batches/${fixtures.batch1Id}/orders`, { token: fixtures.op2Jwt });
    assertEq(r.status, 403, "non-owner");
    r = await api("GET", `/batches/${fixtures.batch1Id}/orders`);
    assertEq(r.status, 401, "no token");

    r = await api("GET", `/batches/${fixtures.batch1Id}/orders`, { token: fixtures.operatorJwt });
    assertEq(r.status, 200, "owner");
    assert(Array.isArray(r.data.orders), "orders array");
    assertEq(r.data.summary.totalOrders, 1, "totalOrders");
    assertEq(r.data.summary.kgSold, 40, "kgSold (150 - 110)");
    assertEq(r.data.summary.kgLeft, 110, "kgLeft");
    assertEq(r.data.summary.revenue, 4850, "revenue = paid orders' totalAmount");
    assertEq(r.data.orders[0].buyerEmail, "buyer@test.com", "buyer row");
    assert(r.data.batch && r.data.batch._id === fixtures.batch1Id, "batch summary present");
  });

  await test("GET /admin/batches - admin only, status filter", async () => {
    assertEq((await api("GET", "/admin/batches")).status, 401, "no token");
    assertEq((await api("GET", "/admin/batches", { token: fixtures.operatorJwt })).status, 403, "operator");
    const all = await api("GET", "/admin/batches", { token: fixtures.adminJwt });
    assertEq(all.status, 200, "admin");
    assert(all.data.batches.some((b) => b._id === fixtures.batch1Id), "delivered batch visible to admin");

    const cancelled = await api("GET", "/admin/batches?status=cancelled", { token: fixtures.adminJwt });
    assertEq(cancelled.status, 200, "filter status");
    assert(cancelled.data.batches.every((b) => b.status === "cancelled"), "filter applies");
    assert(cancelled.data.batches.some((b) => b._id === fixtures.batch2Id), "cancelled batch present");
  });

  await test("public list hides non-open batches unless status=all", async () => {
    const def = await api("GET", "/batches");
    assert(!def.data.batches.some((b) => b._id === fixtures.batch1Id), "delivered leaked by default");
    const all = await api("GET", "/batches?status=all");
    assert(all.data.batches.some((b) => b._id === fixtures.batch1Id), "status=all missing delivered");
    assert(all.data.batches.some((b) => b._id === fixtures.batch2Id), "status=all missing cancelled");
  });
}

async function sectionOrders(fixtures) {
  console.log("\n[orders: buyer pre-order + Stripe session]");
  const db = mongoose.connection.getClient().db();
  const futureDate = new Date(Date.now() + 7 * 86400000).toISOString();

  // Setup: a fresh OPEN batch to order from (batch1 is delivered,
  // batch2 cancelled) + an open batch whose harvest date has passed.
  await test("setup: open order batch + past-harvest batch", async () => {
    const open = await api("POST", "/batches", {
      token: fixtures.operatorJwt,
      body: {
        cropId: fixtures.batchCropId,
        title: "Order Test Batch",
        district: "Dhaka",
        harvestDate: futureDate,
        totalKg: 100,
        pricePerKg: 120,
        minOrderKg: 5,
        deliveryCharge: 50,
      },
    });
    assertEq(open.status, 201, "open batch create");
    fixtures.orderBatchId = open.data.batch._id;

    const now = new Date();
    const { insertedId } = await db.collection("batches").insertOne({
      cropId: new mongoose.Types.ObjectId(fixtures.batchCropId),
      cropName: "Aman Paddy",
      category: "Rice & Grain",
      title: "Past Harvest Batch",
      description: "",
      image: "",
      district: "Dhaka",
      harvestDate: new Date(Date.now() - 86400000),
      totalKg: 30,
      availableKg: 30,
      pricePerKg: 100,
      minOrderKg: 5,
      deliveryCharge: 0,
      status: "open",
      operatorName: "Test Operator",
      operatorEmail: "op@test.com",
      farmName: "Green Fields",
      createdAt: now,
      updatedAt: now,
    });
    fixtures.pastBatchId = String(insertedId);
  });

  const validForm = (overrides = {}) => ({
    batchId: fixtures.orderBatchId,
    quantityKg: 10,
    phone: "01711111111",
    district: "Dhaka",
    address: "12 Kalabagan Road",
    ...overrides,
  });

  await test("POST /orders without a token is 401", async () => {
    const { status } = await api("POST", "/orders", { body: validForm() });
    assertEq(status, 401, "status");
  });

  await test("POST /orders with an empty payload is 400", async () => {
    const { status, data } = await api("POST", "/orders", {
      token: fixtures.buyerJwt,
      body: {},
    });
    assertEq(status, 400, "status");
    assert(String(data.message).toLowerCase().includes("batch id"), `message: ${data.message}`);
  });

  await test("POST /orders with an unknown batch is 404", async () => {
    const { status } = await api("POST", "/orders", {
      token: fixtures.buyerJwt,
      body: validForm({ batchId: "000000000000000000000000" }),
    });
    assertEq(status, 404, "status");
  });

  await test("POST /orders rejects a non-whole quantityKg", async () => {
    const { status, data } = await api("POST", "/orders", {
      token: fixtures.buyerJwt,
      body: validForm({ quantityKg: 10.5 }),
    });
    assertEq(status, 400, "status");
    assert(String(data.message).toLowerCase().includes("whole number"), `message: ${data.message}`);
  });

  await test("POST /orders rejects quantityKg below minOrderKg", async () => {
    const { status, data } = await api("POST", "/orders", {
      token: fixtures.buyerJwt,
      body: validForm({ quantityKg: 3 }),
    });
    assertEq(status, 400, "status");
    assert(String(data.message).includes("Minimum order"), `message: ${data.message}`);
  });

  await test("POST /orders rejects quantityKg above availableKg", async () => {
    const { status, data } = await api("POST", "/orders", {
      token: fixtures.buyerJwt,
      body: validForm({ quantityKg: 101 }),
    });
    assertEq(status, 400, "status");
    assert(String(data.message).includes("available"), `message: ${data.message}`);
  });

  await test("POST /orders rejects an unknown delivery district", async () => {
    const { status, data } = await api("POST", "/orders", {
      token: fixtures.buyerJwt,
      body: validForm({ district: "Atlantis" }),
    });
    assertEq(status, 400, "status");
    assert(String(data.message).toLowerCase().includes("district"), `message: ${data.message}`);
  });

  await test("POST /orders requires phone and address", async () => {
    const { status } = await api("POST", "/orders", {
      token: fixtures.buyerJwt,
      body: validForm({ address: "" }),
    });
    assertEq(status, 400, "status");
  });

  await test("POST /orders rejects a past harvest date", async () => {
    const { status, data } = await api("POST", "/orders", {
      token: fixtures.buyerJwt,
      body: validForm({ batchId: fixtures.pastBatchId }),
    });
    assertEq(status, 400, "status");
    assert(String(data.message).toLowerCase().includes("harvest"), `message: ${data.message}`);
    await db.collection("batches").deleteOne({ _id: new mongoose.Types.ObjectId(fixtures.pastBatchId) });
  });

  await test("POST /orders rejects a non-open batch (409)", async () => {
    const { status } = await api("POST", "/orders", {
      token: fixtures.buyerJwt,
      body: validForm({ batchId: fixtures.batch2Id }), // cancelled in batch section
    });
    assertEq(status, 409, "status");
  });

  await test("POST /orders creates a pending order with server-calculated totalAmount (R2)", async () => {
    const { status, data } = await api("POST", "/orders", {
      token: fixtures.buyerJwt,
      body: validForm(), // 10 kg x 120 + 50 delivery = 1250
    });
    assertEq(status, 201, "status");
    assert(String(data.url).includes("checkout.stripe.com"), `url: ${data.url}`);

    const o = data.order;
    assertEq(o.status, "pending", "status");
    assertEq(o.paymentStatus, "unpaid", "paymentStatus");
    assert(String(o.tranId).startsWith("KH-"), `tranId: ${o.tranId}`);
    assertEq(o.totalAmount, 1250, "totalAmount = 10*120 + 50 (never from body)");
    assertEq(o.quantityKg, 10, "quantityKg");
    assertEq(o.pricePerKg, 120, "pricePerKg copied from batch");
    assertEq(o.deliveryCharge, 50, "deliveryCharge copied from batch");
    assertEq(o.buyerEmail, "buyer@test.com", "buyerEmail from token");
    assertEq(o.buyerName, "Renamed Buyer", "buyerName from token, not body");
    assertEq(o.operatorEmail, "op@test.com", "operatorEmail from batch");
    assertEq(o.batchTitle, "Order Test Batch", "denormalized batchTitle");
    assertEq(o.cropName, "Aman Paddy", "denormalized cropName");
    assertEq(o.deliveryDistrict, "Dhaka", "deliveryDistrict from form");
    fixtures.buyerOrderId = o._id;
    fixtures.buyerOrderTranId = o.tranId;
  });

  await test("client-sent prices/emails are ignored (R2/R3 spoof attempt)", async () => {
    const { status, data } = await api("POST", "/orders", {
      token: fixtures.buyerJwt,
      body: validForm({
        quantityKg: 20,
        pricePerKg: 1,          // spoof - must be ignored
        totalAmount: 1,         // spoof - must be ignored
        buyerEmail: "evil@x.com", // spoof - must be ignored
        status: "confirmed",    // spoof - must be ignored
      }),
    });
    assertEq(status, 201, "status");
    assertEq(data.order.totalAmount, 2450, "20*120 + 50 recomputed server-side");
    assertEq(data.order.buyerEmail, "buyer@test.com", "buyerEmail stays the token's");
    assertEq(data.order.status, "pending", "status forced to pending");
    fixtures.buyerOrderId2 = data.order._id;
  });

  await test("the Checkout Session mirrors the order (amount x100, currency, metadata)", async () => {
    const session = [...mockStripe.sessions.values()].find(
      (s) => s.metadata?.orderId === fixtures.buyerOrderId
    );
    assert(session, "session for the order not found in the mock");
    assertEq(session.amount_total, 125000, "amount_total = 1250 x 100 poisha");
    assertEq(session.currency, "bdt", "currency");
    assertEq(session.metadata.tranId, fixtures.buyerOrderTranId, "metadata.tranId");
    assertEq(session.metadata.batchId, fixtures.orderBatchId, "metadata.batchId");
    assertEq(session.client_reference_id, fixtures.buyerOrderTranId, "client_reference_id");
    assertEq(session.customer_email, "buyer@test.com", "customer_email");
  });

  await test("creating an order does NOT touch availableKg (only the webhook may, R4)", async () => {
    const { status, data } = await api("GET", `/batches/${fixtures.orderBatchId}`);
    assertEq(status, 200, "status");
    assertEq(data.batch.availableKg, 100, "availableKg unchanged after 2 pending orders");
  });

  await test("a failed session marks the order failed (502, /payment/fail case)", async () => {
    // Fail more creates than the SDK can retry (it retries 5xx twice),
    // then always reset so later tests get healthy sessions again.
    mockStripe.control.failNextCreates = 10;
    let status;
    let data;
    try {
      ({ status, data } = await api("POST", "/orders", {
        token: fixtures.buyerJwt,
        body: validForm({ quantityKg: 5 }),
      }));
    } finally {
      mockStripe.control.failNextCreates = 0;
    }
    assertEq(status, 502, "status");
    assert(String(data.message).toLowerCase().includes("checkout"), `message: ${data.message}`);

    const failed = await db
      .collection("orders")
      .find({ buyerEmail: "buyer@test.com", quantityKg: 5, totalAmount: 650 })
      .toArray();
    assertEq(failed.length, 1, "exactly one 5kg/650 BDT order stored");
    assertEq(failed[0].status, "failed", "order frozen as failed");
    assertEq(failed[0].paymentStatus, "unpaid", "paymentStatus stays unpaid");
  });

  await test("GET /orders/my returns only the caller's orders", async () => {
    // foreign order that must never appear
    const now = new Date();
    await db.collection("orders").insertOne({
      batchId: new mongoose.Types.ObjectId(fixtures.orderBatchId),
      batchTitle: "Order Test Batch",
      cropName: "Aman Paddy",
      image: "",
      harvestDate: now,
      operatorEmail: "op@test.com",
      farmName: "Green Fields",
      buyerName: "Stranger",
      buyerEmail: "stranger@test.com",
      buyerPhone: "01999999999",
      deliveryAddress: "Nowhere",
      deliveryDistrict: "Dhaka",
      quantityKg: 7,
      pricePerKg: 120,
      deliveryCharge: 50,
      totalAmount: 890,
      status: "pending",
      paymentStatus: "unpaid",
      tranId: `KH-TEST-FOREIGN-${Date.now()}`,
      createdAt: now,
      updatedAt: now,
    });

    const { status, data } = await api("GET", "/orders/my", { token: fixtures.buyerJwt });
    assertEq(status, 200, "status");
    assert(data.orders.length >= 3, `expected >=3 own orders, got ${data.orders.length}`);
    assert(data.orders.every((o) => o.buyerEmail === "buyer@test.com"), "foreign order leaked");
    assert(!data.orders.some((o) => String(o.tranId).startsWith("KH-TEST-FOREIGN")), "stranger order leaked");
    assert(data.orders.some((o) => o._id === fixtures.buyerOrderId), "first order missing");
    assert(data.orders.some((o) => o._id === fixtures.buyerOrderId2), "second order missing");
  });

  await test("GET /orders/my?status=failed filters correctly; bogus status 400", async () => {
    const failed = await api("GET", "/orders/my?status=failed", { token: fixtures.buyerJwt });
    assertEq(failed.status, 200, "status");
    assert(failed.data.orders.length >= 1, "failed order missing");
    assert(failed.data.orders.every((o) => o.status === "failed"), "filter applies");

    const bogus = await api("GET", "/orders/my?status=banana", { token: fixtures.buyerJwt });
    assertEq(bogus.status, 400, "bogus filter");
  });

  await test("GET /orders/:id - owner 200, others 404 (existence hidden), bad id 400", async () => {
    let r = await api("GET", `/orders/${fixtures.buyerOrderId}`, { token: fixtures.buyerJwt });
    assertEq(r.status, 200, "owner");
    assertEq(r.data.order.tranId, fixtures.buyerOrderTranId, "tranId");

    r = await api("GET", `/orders/${fixtures.buyerOrderId}`, { token: fixtures.operatorJwt });
    assertEq(r.status, 404, "other user");

    r = await api("GET", `/orders/${fixtures.buyerOrderId}`, { token: fixtures.adminJwt });
    assertEq(r.status, 404, "admin (no cross-user reads)");

    r = await api("GET", `/orders/${fixtures.buyerOrderId}`);
    assertEq(r.status, 401, "no token");

    r = await api("GET", "/orders/nope", { token: fixtures.buyerJwt });
    assertEq(r.status, 400, "malformed id");

    r = await api("GET", "/orders/000000000000000000000000", { token: fixtures.buyerJwt });
    assertEq(r.status, 404, "unknown id");
  });
}

async function sectionPayments(fixtures) {
  console.log("\n[payments: webhook truth, session lookup, refunds]");
  const db = mongoose.connection.getClient().db();

  // Mock helpers -----------------------------------------------------
  const sessionFor = (orderId) =>
    [...mockStripe.sessions.values()].find((s) => s.metadata?.orderId === orderId);

  const sessionEvent = (type, eventId, session) => ({
    id: eventId,
    object: "event",
    type,
    data: { object: session },
  });

  async function postWebhook(payload, secret) {
    const bodyStr = JSON.stringify(payload);
    const sig = signWebhook(bodyStr, secret);
    const res = await fetch(`${BASE}/payment/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": sig },
      body: bodyStr,
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* non-JSON */
    }
    return { status: res.status, data };
  }

  // Setup: three more orders for the webhook scenarios (C oversell,
  // D expired, E async-failed). A and B are the orders from Step 6.
  await test("setup: orders C (90kg), D (6kg), E (7kg) for webhook cases", async () => {
    const mk = async (quantityKg) => {
      const { status, data } = await api("POST", "/orders", {
        token: fixtures.buyerJwt,
        body: {
          batchId: fixtures.orderBatchId,
          quantityKg,
          phone: "01711111111",
          district: "Dhaka",
          address: "12 Kalabagan Road",
        },
      });
      assertEq(status, 201, `order ${quantityKg}kg create`);
      return data.order._id;
    };
    fixtures.orderCId = await mk(90);
    fixtures.orderDId = await mk(6);
    fixtures.orderEId = await mk(7);
  });

  await test("POST /payment/webhook without a signature is 400", async () => {
    const res = await fetch(`${BASE}/payment/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assertEq(res.status, 400, "status");
    const data = await res.json();
    assert(String(data.message).toLowerCase().includes("signature"), `message: ${data.message}`);
  });

  await test("POST /payment/webhook with a wrong secret is 400", async () => {
    const payload = sessionEvent("checkout.session.completed", "evt_bad_sig", {
      id: "cs_test_whatever",
    });
    const { status, data } = await postWebhook(payload, "whsec_wrong_secret");
    assertEq(status, 400, "status");
    assert(String(data.message).toLowerCase().includes("signature"), `message: ${data.message}`);
  });

  await test("checkout.session.completed confirms order A + atomic decrement", async () => {
    const session = sessionFor(fixtures.buyerOrderId);
    assert(session, "session A missing");
    session.payment_status = "paid"; // simulate Stripe capture

    const { status, data } = await postWebhook(
      sessionEvent("checkout.session.completed", "evt_completed_a", session)
    );
    assertEq(status, 200, "status");
    assertEq(data.handled, "confirmed", "handled");

    const order = await db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(fixtures.buyerOrderId) });
    assertEq(order.status, "confirmed", "order status");
    assertEq(order.paymentStatus, "paid", "order paymentStatus");

    const batch = await db.collection("batches").findOne({ _id: new mongoose.Types.ObjectId(fixtures.orderBatchId) });
    assertEq(batch.availableKg, 90, "availableKg 100 - 10 (atomic, R4)");

    const row = await db.collection("payments").findOne({ sessionId: session.id });
    assert(row, "payment row missing");
    assertEq(row.status, "VALID", "row status");
    assertEq(row.amount, 1250, "amount = session.amount_total / 100");
    assertEq(row.currency, "bdt", "currency");
    assertEq(row.stripeEventId, "evt_completed_a", "event id claimed");
    assertEq(row.buyerEmail, "buyer@test.com", "buyerEmail copied");
    assertEq(row.operatorEmail, "op@test.com", "operatorEmail copied");
    assertEq(row.cropName, "Aman Paddy", "cropName copied");
    assertEq(row.tranId, fixtures.buyerOrderTranId, "tranId linked");
    assert(String(row.paymentIntentId).startsWith("pi_"), `paymentIntentId: ${row.paymentIntentId}`);
    assert(row.createdAt, "createdAt set by upsert");
    fixtures.orderASessionId = session.id;
  });

  await test("duplicate delivery of the SAME event is a no-op (event-id guard)", async () => {
    const session = sessionFor(fixtures.buyerOrderId);
    const { status, data } = await postWebhook(
      sessionEvent("checkout.session.completed", "evt_completed_a", session)
    );
    assertEq(status, 200, "status");
    assertEq(data.skipped, "duplicate event", "skipped");

    const batch = await db.collection("batches").findOne({ _id: new mongoose.Types.ObjectId(fixtures.orderBatchId) });
    assertEq(batch.availableKg, 90, "no second decrement");
    const rows = await db.collection("payments").find({ sessionId: session.id }).toArray();
    assertEq(rows.length, 1, "still one row");
  });

  await test("replay with a NEW event id is also a no-op (state guard)", async () => {
    const session = sessionFor(fixtures.buyerOrderId);
    const { status, data } = await postWebhook(
      sessionEvent("checkout.session.completed", "evt_completed_a_replay", session)
    );
    assertEq(status, 200, "status");
    assertEq(data.skipped, "order already processed", "skipped");

    const batch = await db.collection("batches").findOne({ _id: new mongoose.Types.ObjectId(fixtures.orderBatchId) });
    assertEq(batch.availableKg, 90, "no decrement");
    const row = await db.collection("payments").findOne({ sessionId: session.id });
    assertEq(row.stripeEventId, "evt_completed_a", "original claim kept");
  });

  await test("amount mismatch -> NO confirmation, no row (manual review)", async () => {
    const session = sessionFor(fixtures.buyerOrderId2);
    assert(session, "session B missing");
    session.payment_status = "paid";
    session.amount_total = session.amount_total + 100; // tamper

    const { status, data } = await postWebhook(
      sessionEvent("checkout.session.completed", "evt_completed_b", session)
    );
    assertEq(status, 200, "status (200 so Stripe stops retrying)");
    assertEq(data.skipped, "amount mismatch", "skipped");

    const order = await db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(fixtures.buyerOrderId2) });
    assertEq(order.status, "pending", "order untouched");
    assertEq(order.paymentStatus, "unpaid", "paymentStatus untouched");
    const rows = await db.collection("payments").find({ sessionId: session.id }).toArray();
    assertEq(rows.length, 0, "no payment row written");
    const batch = await db.collection("batches").findOne({ _id: new mongoose.Types.ObjectId(fixtures.orderBatchId) });
    assertEq(batch.availableKg, 90, "stock untouched");
  });

  await test("oversell loser: guard fails -> cancelled + refund_pending (Challenge 4)", async () => {
    // Simulate a concurrent winner consuming the remaining 90 kg first.
    await db.collection("batches").updateOne(
      { _id: new mongoose.Types.ObjectId(fixtures.orderBatchId) },
      { $inc: { availableKg: -90 } }
    );
    const session = sessionFor(fixtures.orderCId);
    session.payment_status = "paid";

    const { status, data } = await postWebhook(
      sessionEvent("checkout.session.completed", "evt_completed_c", session)
    );
    assertEq(status, 200, "status");
    assertEq(data.handled, "refund_pending", "handled");

    const order = await db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(fixtures.orderCId) });
    assertEq(order.status, "cancelled", "loser order cancelled");
    assertEq(order.paymentStatus, "refund_pending", "enters the refund flow (9.4)");

    const batch = await db.collection("batches").findOne({ _id: new mongoose.Types.ObjectId(fixtures.orderBatchId) });
    assertEq(batch.availableKg, 0, "never goes negative");

    const row = await db.collection("payments").findOne({ sessionId: session.id });
    assertEq(row.status, "VALID", "VALID row kept for the refund");
    assertEq(row.refundStatus, "none", "awaiting admin");
    fixtures.orderCSessionId = session.id;
    fixtures.orderCPaymentIntent = row.paymentIntentId;
  });

  await test("checkout.session.expired -> order failed + CANCELLED row", async () => {
    const session = sessionFor(fixtures.orderDId); // still unpaid in the mock
    const { status, data } = await postWebhook(
      sessionEvent("checkout.session.expired", "evt_expired_d", session)
    );
    assertEq(status, 200, "status");
    assertEq(data.handled, "expired", "handled");

    const order = await db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(fixtures.orderDId) });
    assertEq(order.status, "failed", "order failed");
    assertEq(order.paymentStatus, "unpaid", "nothing was captured");

    const row = await db.collection("payments").findOne({ sessionId: session.id });
    assertEq(row.status, "CANCELLED", "CANCELLED row");
    assertEq(row.amount, 770, "amount = 6*120 + 50");
  });

  await test("checkout.session.async_payment_failed -> order failed + FAILED row", async () => {
    const session = sessionFor(fixtures.orderEId);
    const { status, data } = await postWebhook(
      sessionEvent("checkout.session.async_payment_failed", "evt_async_e", session)
    );
    assertEq(status, 200, "status");
    assertEq(data.handled, "async_payment_failed", "handled");

    const order = await db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(fixtures.orderEId) });
    assertEq(order.status, "failed", "order failed");

    const row = await db.collection("payments").findOne({ sessionId: session.id });
    assertEq(row.status, "FAILED", "FAILED row");
    assertEq(row.amount, 890, "amount = 7*120 + 50");
  });

  await test("unhandled event types answer 200 and are ignored", async () => {
    const { status, data } = await postWebhook({
      id: "evt_unknown_1",
      object: "event",
      type: "invoice.paid",
      data: { object: { id: "in_1" } },
    });
    assertEq(status, 200, "status");
    assertEq(data.handled, "ignored", "handled");
  });

  await test("GET /payment/session - display-only success page data (owner)", async () => {
    const before = await db.collection("payments").countDocuments();
    const batchBefore = await db.collection("batches").findOne({ _id: new mongoose.Types.ObjectId(fixtures.orderBatchId) });

    const { status, data } = await api(
      "GET",
      `/payment/session?session_id=${fixtures.orderASessionId}`,
      { token: fixtures.buyerJwt }
    );
    assertEq(status, 200, "status");
    assertEq(data.session.payment_status, "paid", "session payment_status");
    assertEq(data.session.amount_total, 125000, "session amount_total");
    assertEq(data.order.tranId, fixtures.buyerOrderTranId, "order tranId");
    assertEq(data.order.status, "confirmed", "order status");

    // Never mutates - only the webhook writes.
    const after = await db.collection("payments").countDocuments();
    const batchAfter = await db.collection("batches").findOne({ _id: new mongoose.Types.ObjectId(fixtures.orderBatchId) });
    assertEq(after, before, "no payment rows written");
    assertEq(batchAfter.availableKg, batchBefore.availableKg, "stock untouched");
  });

  await test("GET /payment/session access matrix", async () => {
    assertEq(
      (await api("GET", `/payment/session?session_id=${fixtures.orderASessionId}`)).status,
      401,
      "no token"
    );
    assertEq((await api("GET", "/payment/session", { token: fixtures.buyerJwt })).status, 400, "missing session_id");
    // another user's session is never visible (existence hidden)
    assertEq(
      (await api("GET", `/payment/session?session_id=${fixtures.orderASessionId}`, { token: fixtures.operatorJwt })).status,
      404,
      "other user"
    );
    assertEq(
      (await api("GET", "/payment/session?session_id=cs_test_does_not_exist", { token: fixtures.buyerJwt })).status,
      404,
      "unknown session"
    );
  });

  await test("POST /payment/refunds access + validation matrix", async () => {
    assertEq((await api("POST", "/payment/refunds", { body: {} })).status, 401, "no token");
    assertEq(
      (await api("POST", "/payment/refunds", { token: fixtures.buyerJwt, body: { orderId: fixtures.orderCId } })).status,
      403,
      "buyer"
    );
    assertEq(
      (await api("POST", "/payment/refunds", { token: fixtures.adminJwt, body: {} })).status,
      400,
      "missing orderId"
    );
    assertEq(
      (await api("POST", "/payment/refunds", {
        token: fixtures.adminJwt,
        body: { orderId: "000000000000000000000000" },
      })).status,
      404,
      "unknown order"
    );
    // order A is confirmed/paid - not refundable
    const paid = await api("POST", "/payment/refunds", {
      token: fixtures.adminJwt,
      body: { orderId: fixtures.buyerOrderId },
    });
    assertEq(paid.status, 400, "paid order");
    assert(String(paid.data.message).includes("refund_pending"), `message: ${paid.data.message}`);
  });

  await test("admin refund: induced Stripe failure records refundStatus failed (502)", async () => {
    mockStripe.control.failNextRefunds = 10; // out-retry the SDK's 2 retries
    let result;
    try {
      result = await api("POST", "/payment/refunds", {
        token: fixtures.adminJwt,
        body: { orderId: fixtures.orderCId },
      });
    } finally {
      mockStripe.control.failNextRefunds = 0;
    }
    assertEq(result.status, 502, "status");
    const row = await db.collection("payments").findOne({ sessionId: fixtures.orderCSessionId });
    assertEq(row.refundStatus, "failed", "failure recorded for retry (9.4)");
    const order = await db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(fixtures.orderCId) });
    assertEq(order.paymentStatus, "refund_pending", "order stays refund_pending");
  });

  await test("admin refund retry succeeds -> refundStatus pending + refund id", async () => {
    const { status, data } = await api("POST", "/payment/refunds", {
      token: fixtures.adminJwt,
      body: { orderId: fixtures.orderCId },
    });
    assertEq(status, 200, "status");
    assertEq(data.payment.refundStatus, "pending", "refundStatus");
    assert(String(data.payment.stripeRefundId).startsWith("re_"), `refund id: ${data.payment.stripeRefundId}`);
    assertEq(data.payment.amount, 10850, "amount from the order document (90*120+50)");

    const order = await db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(fixtures.orderCId) });
    assertEq(order.paymentStatus, "refund_pending", "until the webhook lands");

    // second attempt while pending is refused
    const again = await api("POST", "/payment/refunds", {
      token: fixtures.adminJwt,
      body: { orderId: fixtures.orderCId },
    });
    assertEq(again.status, 409, "one live refund per payment");
    fixtures.orderCRefundId = data.payment.stripeRefundId;
  });

  await test("charge.refunded webhook completes the refund (9.4)", async () => {
    const payload = {
      id: "evt_refund_c",
      object: "event",
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_test_c",
          object: "charge",
          payment_intent: fixtures.orderCPaymentIntent,
          amount_refunded: 1085000,
          refunds: {
            data: [
              { id: fixtures.orderCRefundId, object: "refund", amount: 1085000, status: "succeeded" },
            ],
          },
          metadata: {},
        },
      },
    };
    const { status, data } = await postWebhook(payload);
    assertEq(status, 200, "status");
    assertEq(data.handled, "charge_refunded", "handled");

    const row = await db.collection("payments").findOne({ sessionId: fixtures.orderCSessionId });
    assertEq(row.refundStatus, "succeeded", "refundStatus");
    assertEq(row.refundedAmount, 10850, "refundedAmount = 1085000 / 100");
    assert(row.refundedAt, "refundedAt set");
    assertEq(row.stripeEventId, "evt_refund_c", "refund event claimed");

    const order = await db.collection("orders").findOne({ _id: new mongoose.Types.ObjectId(fixtures.orderCId) });
    assertEq(order.paymentStatus, "refunded", "order refunded (final)");

    // replay is a no-op
    const replay = await postWebhook(payload);
    assertEq(replay.status, 200, "replay status");
    assertEq(replay.data.skipped, "duplicate event", "replay skipped");
  });

  await test("GET /payments/my - own history only + status filter", async () => {
    // foreign row that must never appear
    const now = new Date();
    await db.collection("payments").insertOne({
      orderId: new mongoose.Types.ObjectId(fixtures.buyerOrderId),
      batchId: new mongoose.Types.ObjectId(fixtures.orderBatchId),
      tranId: "KH-TEST-FOREIGN-PAY",
      sessionId: "cs_test_foreign_pay",
      paymentIntentId: "pi_test_foreign",
      amount: 999,
      currency: "bdt",
      status: "VALID",
      paymentMethod: "card",
      refundStatus: "none",
      stripeRefundId: "",
      refundedAmount: 0,
      buyerEmail: "stranger@test.com",
      operatorEmail: "op@test.com",
      cropName: "Aman Paddy",
      createdAt: now,
      updatedAt: now,
    });

    const mine = await api("GET", "/payments/my", { token: fixtures.buyerJwt });
    assertEq(mine.status, 200, "status");
    assert(mine.data.payments.length >= 4, `expected >=4 own rows, got ${mine.data.payments.length}`);
    assert(mine.data.payments.every((p) => p.buyerEmail === "buyer@test.com"), "foreign row leaked");
    assert(!mine.data.payments.some((p) => p.sessionId === "cs_test_foreign_pay"), "stranger row leaked");
    assert(mine.data.payments.some((p) => p.status === "VALID"), "VALID row missing");
    assert(mine.data.payments.some((p) => p.refundStatus === "succeeded"), "refunded row missing");

    const valid = await api("GET", "/payments/my?status=VALID", { token: fixtures.buyerJwt });
    assertEq(valid.status, 200, "filter status");
    assert(valid.data.payments.every((p) => p.status === "VALID"), "filter applies");

    const bogus = await api("GET", "/payments/my?status=banana", { token: fixtures.buyerJwt });
    assertEq(bogus.status, 400, "bogus filter");

    // operator has no payments yet
    const operatorRows = await api("GET", "/payments/my", { token: fixtures.operatorJwt });
    assertEq(operatorRows.status, 200, "operator status");
    assertEq(operatorRows.data.payments.length, 0, "operator has no payments");
  });

  await test("GET /admin/payments - admin only, status filter, valid revenue", async () => {
    assertEq((await api("GET", "/admin/payments")).status, 401, "no token");
    assertEq((await api("GET", "/admin/payments", { token: fixtures.operatorJwt })).status, 403, "operator");

    const all = await api("GET", "/admin/payments", { token: fixtures.adminJwt });
    assertEq(all.status, 200, "admin");
    assert(all.data.total >= 5, `expected >=5 rows, got ${all.data.total}`);
    assert(all.data.payments.some((p) => p.status === "VALID"), "VALID row");
    assert(all.data.payments.some((p) => p.status === "FAILED"), "FAILED row");
    assert(all.data.payments.some((p) => p.status === "CANCELLED"), "CANCELLED row");
    // VALID rows: 1250 (order A) + 999 (isolation fixture, stranger) with
    // refundStatus none, while the VALID 10850 refund is EXCLUDED (9.4).
    assertEq(all.data.revenue, 2249, "valid revenue excludes refunded money");

    const cancelled = await api("GET", "/admin/payments?status=CANCELLED", { token: fixtures.adminJwt });
    assertEq(cancelled.status, 200, "filter status");
    assert(cancelled.data.payments.every((p) => p.status === "CANCELLED"), "filter applies");
    assertEq(cancelled.data.payments.length, 1, "exactly one CANCELLED row");

    const bogus = await api("GET", "/admin/payments?status=banana", { token: fixtures.adminJwt });
    assertEq(bogus.status, 400, "bogus filter");
  });
}

async function sectionAi(fixtures) {
  console.log("\n[ai: Harvest Assistant (Gemini)]");

  const ask = (body, token = fixtures.buyerJwt) =>
    api("POST", "/ai/assistant", { token, body });

  // Prompt inspection helper - what did the server actually send?
  const lastPrompt = () => mockGemini.requests.at(-1);

  // Setup: the orders section drained "Order Test Batch" to 0 kg (oversell
  // test), so create a fresh batch with stock for the digest assertions.
  await test("setup: open batch with stock for the digest", async () => {
    const { status, data } = await api("POST", "/batches", {
      token: fixtures.operatorJwt,
      body: {
        cropId: fixtures.batchCropId,
        title: "AI Digest Batch",
        district: "Rajshahi",
        harvestDate: new Date(Date.now() + 5 * 86400000).toISOString(),
        totalKg: 50,
        pricePerKg: 90,
        minOrderKg: 2,
        deliveryCharge: 40,
      },
    });
    assertEq(status, 201, "status");
    fixtures.aiBatchId = data.batch._id;
  });

  await test("config defaults: live Gemini model + 20s per-attempt timeout", async () => {
    // env.js's fallbacks must stay valid for any environment that omits
    // these vars (e.g. a fresh deployment): Google retired gemini-2.0-flash
    // (404 "no longer available"), and a 10s default aborted healthy
    // gemini-3.8-flash calls measured up to ~16s. Empty-string overrides
    // are NOT overwritten by dotenv, so the child process sees the pure
    // defaults, not this machine's .env.
    const envUrl = pathToFileURL(path.join(ROOT, "src/config/env.js")).href;
    const script =
      `import(${JSON.stringify(envUrl)})` +
      `.then((m) => console.log(JSON.stringify({` +
      ` model: m.default.GEMINI_MODEL, timeout: m.default.GEMINI_TIMEOUT_MS })));`;
    const res = spawnSync(process.execPath, ["-e", script], {
      cwd: ROOT,
      env: { ...process.env, GEMINI_MODEL: "", GEMINI_TIMEOUT_MS: "" },
      encoding: "utf8",
      timeout: 15000,
    });
    assertEq(res.status, 0, `child exited cleanly: ${res.stderr?.slice(0, 300)}`);
    const parsed = JSON.parse(String(res.stdout).trim());
    assertEq(parsed.model, "gemini-3.8-flash", "default GEMINI_MODEL is a live model");
    assertEq(parsed.timeout, 20000, "default GEMINI_TIMEOUT_MS");
  });

  await test("POST /ai/assistant without a token is 401", async () => {
    const { status } = await api("POST", "/ai/assistant", { body: { message: "hi" } });
    assertEq(status, 401, "status");
  });

  await test("POST /ai/assistant with an empty body is 400", async () => {
    const { status, data } = await ask({});
    assertEq(status, 400, "status");
    assert(String(data.message).toLowerCase().includes("message"), `message: ${data.message}`);
  });

  await test("POST /ai/assistant rejects an over-long message (400)", async () => {
    const { status, data } = await ask({ message: "x".repeat(2001) });
    assertEq(status, 400, "status");
    assert(String(data.message).includes("2000"), `message: ${data.message}`);
  });

  await test("POST /ai/assistant returns { reply } and injects system instruction + real data", async () => {
    const before = mockGemini.requests.length;
    const { status, data } = await ask({ message: "I need 10 kg of mango in Dhaka" });
    assertEq(status, 200, "status");
    assertEq(data.success, true, "success shape");
    assert(String(data.reply).startsWith("MOCK REPLY"), `reply: ${data.reply}`);

    assertEq(mockGemini.requests.length, before + 1, "one Gemini call made");
    const sent = lastPrompt();
    // system instruction (plan 10, verbatim start)
    const sys = sent.systemInstruction?.parts?.map((p) => p.text).join("") ?? "";
    assert(String(sys).includes("KrishiHaat's friendly farm-produce assistant"), "system instruction");
    assert(String(sys).includes("Stay on topic"), "system instruction on-topic rule");

    const contents = Array.isArray(sent.contents) ? JSON.stringify(sent.contents) : String(sent.contents ?? "");
    assert(contents.includes("REAL PLATFORM DATA"), "data digest section");
    // the fresh open batch with stock must be in the digest...
    assert(contents.includes("AI Digest Batch"), "open batch with stock injected");
    assert(contents.includes("Rajshahi"), "batch district injected");
    // ...while the drained batch (availableKg 0) must NOT be (plan 10)
    assert(!contents.includes("Order Test Batch"), "sold-out batch excluded");
    assert(contents.includes("Aman Paddy"), "crop injected");
    assert(contents.includes("BUYER'S QUESTION"), "question section");
    assert(contents.includes("I need 10 kg of mango in Dhaka"), "buyer message");
  });

  await test("every logged-in role may use the assistant (verifyUser)", async () => {
    const op = await ask({ message: "what is open?" }, fixtures.operatorJwt);
    assertEq(op.status, 200, "operator");
    assert(String(op.data.reply).startsWith("MOCK REPLY"), "operator reply");

    const admin = await ask({ message: "what is open?" }, fixtures.adminJwt);
    assertEq(admin.status, 200, "admin");
  });

  await test("Gemini quota exhaustion maps to a friendly 429 (not retried)", async () => {
    mockGemini.control.mode = "quota";
    try {
      const before = mockGemini.requests.length;
      const { status, data } = await ask({ message: "any batches?" });
      assertEq(status, 429, "status");
      assert(String(data.message).toLowerCase().includes("please wait"), `message: ${data.message}`);
      assert(!String(data.message).toLowerCase().includes("quota"), "no upstream jargon leaked");
      assertEq(mockGemini.requests.length, before + 1, "429 is NOT retried (exactly one attempt)");
    } finally {
      mockGemini.control.mode = "ok";
    }
  });

  await test("Gemini 5xx maps to a friendly 502 after retry exhaustion (3 attempts)", async () => {
    mockGemini.control.mode = "server-error";
    try {
      const before = mockGemini.requests.length;
      const { status, data } = await ask({ message: "any batches?" });
      assertEq(status, 502, "status");
      assert(String(data.success) === "false", "error shape");
      assert(String(data.message).toLowerCase().includes("try again"), `message: ${data.message}`);
      assertEq(
        mockGemini.requests.length,
        before + 3,
        "exactly 3 total attempts (bounded retries, then give up)"
      );
    } finally {
      mockGemini.control.mode = "ok";
    }
  });

  await test("Gemini hang (no response) aborted by per-attempt timeout -> bounded 502, no retry", async () => {
    // Regression test for the stuck "..." dots: with no timeout anywhere a
    // hung provider request never settled, so the chat could wait forever.
    // A timeout already spent the full single-attempt budget, so it must
    // NOT be retried (three stacked timeouts would outlive the client's
    // own 40s AbortSignal while a hung provider can only hang again).
    mockGemini.control.mode = "hang";
    let guard;
    try {
      const before = mockGemini.requests.length;
      const started = Date.now();
      // Race guard: if the timeout regresses, FAIL loudly instead of
      // hanging the whole suite.
      const result = await Promise.race([
        ask({ message: "slow provider probe" }),
        new Promise((_, reject) => {
          guard = setTimeout(
            () => reject(new Error("assistant request did not settle within 20s")),
            20000
          );
        }),
      ]);
      const elapsed = Date.now() - started;
      assertEq(result.status, 502, "status");
      assert(
        String(result.data.message).toLowerCase().includes("try again"),
        `message: ${result.data.message}`
      );
      assertEq(
        mockGemini.requests.length,
        before + 1,
        "exactly 1 attempt (the timeout ends the retry sequence)"
      );
      assert(elapsed >= 800, `gave up after only ${elapsed}ms - timeout did not fire`);
      assert(elapsed < 5000, `settled in ${elapsed}ms - response not bounded`);
    } finally {
      clearTimeout(guard);
      mockGemini.control.mode = "ok";
    }
  });

  await test("fast failure is retried but a timeout ends the sequence (no stacked waits)", async () => {
    // attempt 1: fast 500 (transient -> retried). attempt 2: hangs -> the
    // per-attempt timeout fires and MUST stop the retries. Without that
    // rule, raising GEMINI_TIMEOUT_MS would let timed-out attempts stack
    // past the chat client's 40s budget (the original infinite-loading
    // bug, reborn as a client-side timeout).
    mockGemini.control.failNext = 1;
    mockGemini.control.hangNext = 1;
    let guard;
    try {
      const before = mockGemini.requests.length;
      const started = Date.now();
      const result = await Promise.race([
        ask({ message: "fast fail then hang" }),
        new Promise((_, reject) => {
          guard = setTimeout(
            () => reject(new Error("assistant request did not settle within 20s")),
            20000
          );
        }),
      ]);
      const elapsed = Date.now() - started;
      assertEq(result.status, 502, "status");
      assertEq(
        mockGemini.requests.length,
        before + 2,
        "fast failure retried once, then the timeout stopped the sequence"
      );
      assert(elapsed >= 800, "per-attempt timeout fired");
      assert(elapsed < 6000, `settled in ${elapsed}ms - a third attempt leaked through`);
    } finally {
      clearTimeout(guard);
      mockGemini.control.failNext = 0;
      mockGemini.control.hangNext = 0;
    }
  });

  await test("transient Gemini failure is retried and succeeds on the next attempt", async () => {
    // First attempt fails (500), the retry succeeds - one failure injected.
    mockGemini.control.failNext = 1;
    try {
      const before = mockGemini.requests.length;
      const { status, data } = await ask({ message: "please recover on retry" });
      assertEq(status, 200, "status after successful retry");
      assertEq(data.success, true, "success shape");
      assert(String(data.reply).startsWith("MOCK REPLY"), `reply: ${data.reply}`);
      assertEq(mockGemini.requests.length, before + 2, "one failed attempt + one retry");
    } finally {
      mockGemini.control.failNext = 0;
    }
  });

  await test("Gemini 400 is not retried (exactly one attempt, mapped to 503)", async () => {
    mockGemini.control.mode = "bad-request";
    try {
      const before = mockGemini.requests.length;
      const { status, data } = await ask({ message: "bad request probe" });
      assertEq(status, 503, "request/key problem mapped to 503");
      assert(String(data.message).toLowerCase().includes("temporarily unavailable"), `message: ${data.message}`);
      assertEq(mockGemini.requests.length, before + 1, "400 is NOT retried (exactly one attempt)");
    } finally {
      mockGemini.control.mode = "ok";
    }
  });

  // LAST: this burns the 10/min budget for buyer@test.com, so nothing
  // after it may depend on the assistant still being reachable.
  await test("rate limit: 11 requests in a minute -> 429 with Retry-After", async () => {
    let last;
    for (let i = 0; i < 11; i += 1) {
      last = await ask({ message: `ping ${i}` });
    }
    assertEq(last.status, 429, "11th request in the window");
    assert(String(last.data.message).toLowerCase().includes("too many"), `message: ${last.data.message}`);
    assert(last.headers.get("retry-after"), "Retry-After header set");

    // a different user is unaffected (keyed by email, not IP)
    const other = await ask({ message: "still works?" }, fixtures.operatorJwt);
    assertEq(other.status, 200, "another user is not starved");
  });
}

async function sectionStats(fixtures) {
  console.log("\n[stats: user / operator / admin dashboards]");
  const db = mongoose.connection.getClient().db();

  /*
   * Independent expected-value calculators: plain JS over a raw find(),
   * deliberately NOT aggregation pipelines, so a bug in the service's
   * $group logic cannot be mirrored here by accident.
   */
  async function expectedUserStats(email) {
    const orders = await db.collection("orders").find({ buyerEmail: email }).toArray();
    const captured = orders.filter((o) => ["paid", "refund_pending"].includes(o.paymentStatus));
    return {
      totalOrders: orders.length,
      activeOrders: orders.filter((o) => ["confirmed", "dispatched"].includes(o.status)).length,
      totalKg: captured.reduce((s, o) => s + o.quantityKg, 0),
      totalSpent: captured.reduce((s, o) => s + o.totalAmount, 0),
    };
  }

  async function expectedOperatorStats(email) {
    const batches = await db.collection("batches").find({ operatorEmail: email }).toArray();
    const payments = await db.collection("payments")
      .find({ operatorEmail: email, status: "VALID", refundStatus: { $ne: "succeeded" } })
      .toArray();
    return {
      totalBatches: batches.length,
      openBatches: batches.filter((b) => b.status === "open").length,
      kgSold: batches.reduce((s, b) => s + (b.totalKg - b.availableKg), 0),
      revenue: payments.reduce((s, p) => s + p.amount, 0),
    };
  }

  await test("GET /user/stats without a token is 401", async () => {
    const { status } = await api("GET", "/user/stats");
    assertEq(status, 401, "status");
  });

  await test("GET /user/stats returns the buyer's own KPIs", async () => {
    const { status, data } = await api("GET", "/user/stats", { token: fixtures.buyerJwt });
    assertEq(status, 200, "status");
    assertEq(data.success, true, "success shape");

    const expected = await expectedUserStats("buyer@test.com");
    assertEq(data.totalOrders, expected.totalOrders, "totalOrders");
    assertEq(data.activeOrders, expected.activeOrders, "activeOrders");
    assertEq(data.totalKg, expected.totalKg, "totalKg (captured orders only)");
    assertEq(data.totalSpent, expected.totalSpent, "totalSpent (captured orders only)");
    assert(expected.totalOrders >= 6, `fixture sanity: ${expected.totalOrders} orders`);
  });

  await test("GET /user/stats scopes by JWT email (another user sees only theirs)", async () => {
    const { status, data } = await api("GET", "/user/stats", { token: fixtures.operatorJwt });
    assertEq(status, 200, "status");
    const expected = await expectedUserStats("op@test.com");
    assertEq(data.totalOrders, expected.totalOrders, "operator's own orders only");
    // the operator placed no orders, while the buyer has many
    assertEq(data.totalOrders, 0, "operator has no orders");
  });

  await test("GET /operator/stats requires an operator token (403 for user/admin)", async () => {
    assertEq((await api("GET", "/operator/stats")).status, 401, "no token");
    assertEq((await api("GET", "/operator/stats", { token: fixtures.buyerJwt })).status, 403, "buyer");
    assertEq((await api("GET", "/operator/stats", { token: fixtures.adminJwt })).status, 403, "admin");
  });

  await test("GET /operator/stats returns the operator's own batch KPIs", async () => {
    const { status, data } = await api("GET", "/operator/stats", { token: fixtures.operatorJwt });
    assertEq(status, 200, "status");

    const expected = await expectedOperatorStats("op@test.com");
    assertEq(data.totalBatches, expected.totalBatches, "totalBatches");
    assertEq(data.openBatches, expected.openBatches, "openBatches");
    assertEq(data.kgSold, expected.kgSold, "kgSold = totalKg - availableKg");
    assertEq(data.revenue, expected.revenue, "revenue = VALID payments, refunds excluded");
    assert(expected.totalBatches >= 4, `fixture sanity: ${expected.totalBatches} batches`);
    assert(expected.kgSold > 0, `fixture sanity: kgSold ${expected.kgSold}`);
  });

  await test("GET /admin/stats requires an admin token (403 for others)", async () => {
    assertEq((await api("GET", "/admin/stats")).status, 401, "no token");
    assertEq((await api("GET", "/admin/stats", { token: fixtures.buyerJwt })).status, 403, "buyer");
    assertEq((await api("GET", "/admin/stats", { token: fixtures.operatorJwt })).status, 403, "operator");
  });

  await test("GET /admin/stats returns platform KPIs + valid revenue", async () => {
    const { status, data } = await api("GET", "/admin/stats", { token: fixtures.adminJwt });
    assertEq(status, 200, "status");

    assertEq(data.totalUsers, await db.collection("users").countDocuments(), "totalUsers");
    assertEq(
      data.totalOperators,
      await db.collection("users").countDocuments({ role: "operator" }),
      "totalOperators"
    );
    assertEq(
      data.pendingOperators,
      await db.collection("users").countDocuments({ role: "operator", isVerified: false }),
      "pendingOperators"
    );
    assertEq(data.totalBatches, await db.collection("batches").countDocuments(), "totalBatches");

    // Same global KPI as GET /admin/payments: VALID minus completed refunds.
    const payments = await db.collection("payments")
      .find({ status: "VALID", refundStatus: { $ne: "succeeded" } })
      .toArray();
    assertEq(data.revenue, payments.reduce((s, p) => s + p.amount, 0), "valid revenue");
    assert(data.revenue > 0, `fixture sanity: revenue ${data.revenue}`);
  });

  await test("GET /admin/stats chart series: 12 zero-filled months, current month counted", async () => {
    const { status, data } = await api("GET", "/admin/stats", { token: fixtures.adminJwt });
    assertEq(status, 200, "status");

    const series = data.ordersPerMonth;
    assert(Array.isArray(series), "ordersPerMonth is an array");
    assertEq(series.length, 12, "12 months");

    // ascending YYYY-MM, contiguous
    for (let i = 1; i < series.length; i += 1) {
      assert(series[i].month > series[i - 1].month, `ascending at ${i}: ${series[i - 1].month} -> ${series[i].month}`);
    }
    // every entry has the right shape
    assert(series.every((s) => /^\d{4}-\d{2}$/.test(s.month) && Number.isInteger(s.orders)), "shape");

    // every fixture order was created during this run -> the current month
    // must account for ALL of them.
    const now = new Date();
    const currentKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const current = series.find((s) => s.month === currentKey);
    assert(current, `current month ${currentKey} missing from series`);
    assertEq(current.orders, await db.collection("orders").countDocuments(), "current month counts every order");
  });

  await test("a user's stats never include another user's orders (spoof-proof)", async () => {
    // The stranger's order exists in the DB; buyer numbers must ignore it.
    const stranger = await db.collection("orders").countDocuments({ buyerEmail: "stranger@test.com" });
    assert(stranger > 0, "fixture: stranger order exists");

    const { data } = await api("GET", "/user/stats", { token: fixtures.buyerJwt });
    const expected = await expectedUserStats("buyer@test.com");
    assertEq(data.totalOrders, expected.totalOrders, "stranger's orders excluded");
    assert(data.totalOrders < (await db.collection("orders").countDocuments()), "not the global count");
  });
}

async function sectionMatrix(fixtures) {
  console.log("\n[matrix: every route's auth + role gate]");

  /*
   * Table-driven sweep of the whole API surface (plan 7.4 + 8).
   * For each protected route we assert three things:
   *   no token      -> 401
   *   wrong role    -> 403
   *   correct role  -> NOT 401 and NOT 403 (the gate passed; the handler
   *                    may still 400/404 on dummy input, which is fine)
   * Public routes must answer 200 with no token at all.
   *
   * The operator account is verified at this point (batch section), so
   * operator rows exercise the real role rule, not the verification gate.
   */
  const bogusId = "000000000000000000000000";
  const dummy = { message: "matrix probe", batchId: bogusId, quantityKg: 1 };

  // [method, path, access, wrong-role token]
  //   access: "public" | "user" | "operator" | "admin"
  const routes = [
    ["GET", "/profile", "user", null],
    ["PATCH", "/profile", "user", null],
    ["GET", "/admin/users", "admin", fixtures.buyerJwt],
    ["PATCH", `/admin/users/${fixtures.op2Id}/verify`, "admin", fixtures.buyerJwt],
    ["GET", "/crops", "public", null],
    ["POST", "/crops", "admin", fixtures.buyerJwt],
    ["POST", "/uploads/image", "public", null],
    ["PATCH", `/crops/${bogusId}`, "admin", fixtures.buyerJwt],
    ["DELETE", `/crops/${bogusId}`, "admin", fixtures.buyerJwt],
    ["GET", "/batches", "public", null],
    ["GET", `/batches/${bogusId}`, "public", null],
    ["GET", "/batches/mine", "operator", fixtures.buyerJwt],
    ["POST", "/batches", "operator", fixtures.buyerJwt],
    ["PATCH", `/batches/${bogusId}`, "operator", fixtures.buyerJwt],
    ["DELETE", `/batches/${bogusId}`, "operator", fixtures.buyerJwt],
    ["PATCH", `/batches/${bogusId}/status`, "operator", fixtures.buyerJwt],
    ["GET", `/batches/${bogusId}/orders`, "operator", fixtures.buyerJwt],
    ["GET", "/admin/batches", "admin", fixtures.buyerJwt],
    ["POST", "/orders", "user", null],
    ["GET", "/orders/my", "user", null],
    ["GET", `/orders/${bogusId}`, "user", null],
    ["GET", "/payment/session?session_id=x", "user", null],
    ["POST", "/payment/refunds", "admin", fixtures.buyerJwt],
    ["GET", "/payments/my", "user", null],
    ["GET", "/admin/payments", "admin", fixtures.buyerJwt],
    ["POST", "/ai/assistant", "user", null],
    ["GET", "/user/stats", "user", null],
    ["GET", "/operator/stats", "operator", fixtures.buyerJwt],
    ["GET", "/admin/stats", "admin", fixtures.buyerJwt],
  ];

  const tokenFor = {
    user: fixtures.buyerJwt,
    operator: fixtures.operatorJwt,
    admin: fixtures.adminJwt,
  };

  // fetch() refuses a body on GET/HEAD - only send one where it applies.
  const payload = (method) => (method === "GET" ? {} : { body: dummy });

  // One test per access level keeps the output readable while still
  // covering every row of the table.
  for (const access of ["public", "user", "operator", "admin"]) {
    const rows = routes.filter((r) => r[2] === access);
    await test(`matrix [${access}]: ${rows.length} routes gate correctly`, async () => {
      for (const [method, path, , wrongToken] of rows) {
        const tag = `${method} ${path}`;

        // 1. no token
        const anon = await api(method, path, payload(method));
        if (access === "public") {
          assert(anon.status !== 401 && anon.status !== 403, `${tag}: public route gated (${anon.status})`);
        } else {
          assertEq(anon.status, 401, `${tag} without token`);
        }

        // 2. wrong role (only where a distinct wrong role exists)
        if (wrongToken) {
          const wrong = await api(method, path, { token: wrongToken, ...payload(method) });
          assertEq(wrong.status, 403, `${tag} with the wrong role`);
        }

        // 3. correct role passes the gate
        if (access !== "public") {
          const okRes = await api(method, path, { token: tokenFor[access], ...payload(method) });
          assert(
            okRes.status !== 401 && okRes.status !== 403,
            `${tag} with ${access} token was gated (${okRes.status})`
          );
        }
      }
    });
  }

  await test("matrix: the Stripe webhook is reachable with NO token (signature is the auth)", async () => {
    const res = await fetch(`${BASE}/payment/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    // 400 = signature rejected; the point is it is NOT 401/403.
    assertEq(res.status, 400, "signature check, not an auth gate");
  });

  await test("matrix: unknown API paths are 404 in the standard error shape", async () => {
    const { status, data } = await api("GET", "/definitely-not-a-route");
    assertEq(status, 404, "status");
    assertEq(data.success, false, "success shape");
    assert(typeof data.message === "string" && data.message.length > 0, "message present");
  });
}

/* ------------------------------------------------------------------ */
/* One-click demo login                                                */
/* ------------------------------------------------------------------ */
async function sectionDemoLogin() {
  console.log("\n[demo-login: env credentials + Better Auth + rate limits]");
  const db = mongoose.connection.getClient().db();

  // Create the three fake demo accounts through Better Auth sign-up (real
  // scrypt hashes + accounts rows), then promote flags via MongoDB exactly
  // like seed/seed.js does (Better Auth hooks force user/operator on sign-up).
  const demoSpecs = [
    {
      email: "demo.admin@test.com",
      name: "Demo Admin Fixture",
      password: "AdminOnlyDemoPass1", // proves DEMO_ADMIN_PASSWORD beats shared password
      signUpRole: "user",
      promote: { role: "admin", isVerified: true },
    },
    {
      email: "demo.operator@test.com",
      name: "Demo Operator Fixture",
      password: "SharedDemoPass1",
      signUpRole: "operator",
      farmName: "Demo Farm",
      promote: { role: "operator", isVerified: true },
    },
    {
      email: "demo.buyer@test.com",
      name: "Demo Buyer Fixture",
      password: "SharedDemoPass1",
      signUpRole: "user",
      promote: { role: "user", isVerified: false },
    },
  ];
  for (const spec of demoSpecs) {
    const res = await signUp({
      name: spec.name,
      email: spec.email,
      password: spec.password,
      role: spec.signUpRole,
      district: "Dhaka",
      phone: "01700000099",
      ...(spec.farmName ? { farmName: spec.farmName } : {}),
    });
    assertEq(res.status, 200, `fixture sign-up ${spec.email}: ${res.data?.message}`);
    await db.collection("users").updateOne({ email: spec.email }, { $set: spec.promote });
  }

  // Track sessionTokens from tests so we can clean up sessions at the end.
  const issuedSessionTokens = [];

  await test("demo admin logs in via Better Auth + JWT (per-role password override, no secret leaked)", async () => {
    const { status, data } = await api("POST", "/auth/demo-login", { body: { role: "admin" } });
    assertEq(status, 200, `status: ${data?.message}`);
    assertEq(data.success, true, "success");
    assertEq(data.user.role, "admin", "role");
    assertEq(data.user.email, "demo.admin@test.com", "email");
    assert(typeof data.token === "string" && data.token.length > 20, "JWT returned");
    assert(typeof data.sessionToken === "string" && data.sessionToken.length > 10, "sessionToken returned");
    const raw = JSON.stringify(data);
    assert(!raw.includes("AdminOnlyDemoPass1") && !raw.includes("SharedDemoPass1"), "password must never be returned");

    // Returned JWT passes admin gate.
    const adminRes = await api("GET", "/admin/users", { token: data.token });
    assertEq(adminRes.status, 200, `GET /admin/users with demo JWT: ${adminRes.status}`);

    // Returned sessionToken is a REAL Better Auth session (exchanges at /auth/token).
    const exchanged = await api("POST", "/auth/token", { token: data.sessionToken });
    assertEq(exchanged.status, 200, `sessionToken exchange: ${exchanged.status}`);
    assertEq(exchanged.data.user.role, "admin", "re-exchanged role");
    issuedSessionTokens.push(data.sessionToken);
  });

  await test("demo operator logs in (verified) and cannot reach admin routes", async () => {
    const { status, data } = await api("POST", "/auth/demo-login", { body: { role: "operator" } });
    assertEq(status, 200, `status: ${data?.message}`);
    assertEq(data.user.role, "operator", "role");
    assertEq(data.user.isVerified, true, "isVerified from DB");
    assertEq(data.user.email, "demo.operator@test.com", "email");
    assert(!JSON.stringify(data).includes("SharedDemoPass1"), "password not leaked");
    issuedSessionTokens.push(data.sessionToken);

    assertEq((await api("GET", "/batches/mine", { token: data.token })).status, 200, "GET /batches/mine");
    assertEq((await api("GET", "/admin/users", { token: data.token })).status, 403, "GET /admin/users -> 403");
  });

  await test("demo buyer logs in as user and is blocked from operator/admin routes", async () => {
    const { status, data } = await api("POST", "/auth/demo-login", { body: { role: "buyer" } });
    assertEq(status, 200, `status: ${data?.message}`);
    assertEq(data.user.role, "user", "role");
    assertEq(data.user.email, "demo.buyer@test.com", "email");
    issuedSessionTokens.push(data.sessionToken);

    assertEq((await api("GET", "/orders/my", { token: data.token })).status, 200, "GET /orders/my");
    assertEq((await api("GET", "/admin/users", { token: data.token })).status, 403, "GET /admin/users -> 403");
    assertEq(
      (await api("POST", "/batches", { token: data.token, body: { title: "x" } })).status,
      403,
      "POST /batches -> 403"
    );
  });

  await test("demo login rejects an unknown role with 400", async () => {
    const { status, data } = await api("POST", "/auth/demo-login", { body: { role: "superadmin" } });
    assertEq(status, 400, "status");
    assertEq(data.success, false, "success");
  });

  await test("demo login refuses caller-supplied email or password (400) and mints nothing", async () => {
    const { status, data } = await api("POST", "/auth/demo-login", {
      body: { role: "admin", email: "buyer@test.com", password: "Secret1" },
    });
    assertEq(status, 400, "status");
    assert(!data.token && !data.sessionToken, "no token may be minted from client credentials");

    const emailOnly = await api("POST", "/auth/demo-login", {
      body: { role: "buyer", email: "admin@test.com" },
    });
    assertEq(emailOnly.status, 400, "email-only override status");
    assert(!emailOnly.data.token, "no token on email-only override");
  });

  await test("demo login refuses an account whose DB role does not match the button (403)", async () => {
    await db.collection("users").updateOne({ email: "demo.buyer@test.com" }, { $set: { role: "operator" } });
    try {
      const { status, data } = await api("POST", "/auth/demo-login", { body: { role: "buyer" } });
      assertEq(status, 403, "status");
      assert(!data.token && !data.sessionToken, "no token on role mismatch");
    } finally {
      await db.collection("users").updateOne({ email: "demo.buyer@test.com" }, { $set: { role: "user" } });
    }
  });

  await test("demo login returns 404 when the configured demo account does not exist", async () => {
    await db.collection("users").updateOne(
      { email: "demo.operator@test.com" },
      { $set: { email: "demo.operator.renamed@test.com" } }
    );
    try {
      const { status, data } = await api("POST", "/auth/demo-login", { body: { role: "operator" } });
      assertEq(status, 404, "status");
      assert(!data.token, "no token for missing account");
    } finally {
      await db.collection("users").updateOne(
        { email: "demo.operator.renamed@test.com" },
        { $set: { email: "demo.operator@test.com" } }
      );
    }
  });

  await test("demo login creates a revocable Better Auth session (sign-out kills it)", async () => {
    const sessionToken = issuedSessionTokens[2]; // buyer's Better Auth session token
    assert(sessionToken, "buyer session token recorded");
    const out = await api("POST", "/auth/sign-out", { token: sessionToken, body: {} });
    assert(out.status === 200 || out.status === 204, `sign-out status: ${out.status}`);
    const sessionAfter = await api("GET", "/auth/get-session", { token: sessionToken });
    assert(!sessionAfter.data || !sessionAfter.data.user, "Better Auth session must be revoked after sign-out");
    // The JWT minted earlier still follows the standard stateless JWT rule,
    // while role/isVerified are still re-read from Mongo on every request.
  });

  await test("demo login is rate limited per IP (429 + Retry-After after 10/min)", async () => {
    // Budget check: earlier tests made 8 calls to /auth/demo-login from
    // 127.0.0.1 (admin, operator, buyer, bad role, 2 credential-override
    // attempts, role mismatch, missing account). 2 remain in the 10/min
    // window; the 11th request must be rejected with 429.
    for (let i = 0; i < 2; i += 1) {
      const res = await api("POST", "/auth/demo-login", { body: { role: "bad-role" } });
      assertEq(res.status, 400, `request ${9 + i} should hit handler, not 429`);
    }
    const limited = await api("POST", "/auth/demo-login", { body: { role: "bad-role" } });
    assertEq(limited.status, 429, "11th request must be rate limited");
    assertEq(limited.data.success, false, "error shape");
    assert(limited.headers.get("retry-after"), "Retry-After header present");
  });

  // Clean up the sessions we created so later suite sections see a tidy DB.
  await db.collection("sessions").deleteMany({
    token: { $in: issuedSessionTokens.filter(Boolean) },
  });
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */
async function main() {
  console.log(`KrishiHaat server tests -> ${BASE}`);
  await startMockStripe();
  console.log(`mock stripe up on :${mockStripe.port}`);
  await startMockGemini();
  console.log(`mock gemini up on :${mockGemini.port}`);
  await startMockImgBB();
  console.log(`mock imgbb up on :${mockImgBB.port}`);
  await startServer();
  console.log("server up");

  await mongoose.connect(env.MONGODB_URI);
  await resetDatabase();

  const fixtures = {};
  try {
    await sectionHealth();
    await sectionAuth(fixtures);
    await sectionProfile(fixtures);
    await sectionUploads(fixtures);
    await sectionAdminUsers(fixtures);
    await sectionCrops(fixtures);
    await sectionBatches(fixtures);
    await sectionOrders(fixtures);
    await sectionPayments(fixtures);
    await sectionAi(fixtures);
    await sectionStats(fixtures);
    await sectionMatrix(fixtures);
    // Runs LAST: its final test intentionally exhausts the per-IP
    // demo-login rate limit, which must not affect any other section.
    await sectionDemoLogin();
    // (all sections landed - see the section list above)
  } finally {
    await mongoose.disconnect().catch(() => {});
    await stopServer();
    stopMockStripe();
    stopMockGemini();
    stopMockImgBB();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    for (const f of failures) console.log(`  - ${f.name}: ${f.err.message}`);
    process.exitCode = 1;
  }
}

main().catch(async (err) => {
  console.error("FATAL:", err);
  console.error(serverLog.join(""));
  await stopServer();
  stopMockStripe();
  stopMockImgBB();
  process.exit(1);
});
