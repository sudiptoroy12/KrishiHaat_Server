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
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

import env from "../src/config/env.js";
import { signToken } from "../src/utils/jwt.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = process.env.TEST_PORT || 5055;
const BASE = `http://127.0.0.1:${PORT}/api`;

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
  return { status: res.status, data };
}

/* ------------------------------------------------------------------ */
/* Server lifecycle                                                    */
/* ------------------------------------------------------------------ */
let child = null;
const serverLog = [];

async function startServer() {
  child = spawn(process.execPath, ["src/server.js"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), NODE_ENV: "test" },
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

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */
async function main() {
  console.log(`KrishiHaat server tests -> ${BASE}`);
  await startServer();
  console.log("server up");

  await mongoose.connect(env.MONGODB_URI);
  await resetDatabase();

  const fixtures = {};
  try {
    await sectionHealth();
    await sectionAuth(fixtures);
    await sectionProfile(fixtures);
    await sectionAdminUsers(fixtures);
    await sectionCrops(fixtures);
    await sectionBatches(fixtures);
    // future sections: order, payment, ai, stats
  } finally {
    await mongoose.disconnect().catch(() => {});
    await stopServer();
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
  process.exit(1);
});
