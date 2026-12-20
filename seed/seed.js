/**
 * KrishiHaat development seed - `seed/seed.js` (DEVELOPMENT_PLAN.md 6.1).
 *
 * Populates the development database with a realistic, self-consistent
 * dataset:
 *
 *   users     1 admin, 2 verified operators, 1 unverified operator,
 *             2 buyers - created through Better Auth sign-up (real password
 *             hashing + accounts/sessions), then promoted with a plain
 *             Mongoose update, because the sign-up hook can never produce an
 *             admin or a verified operator (R3 - same pattern the admin
 *             endpoints use).
 *   crops     10 crops covering all 6 categories (1 deactivated).
 *   batches   11 harvest batches across all 4 statuses, including one
 *             sold-out open batch. availableKg = totalKg - kg already paid
 *             for (the exact rule the webhook enforces).
 *   orders    20 sample orders: paid, refund_pending, pending and failed.
 *   payments  1 VALID row per order whose money was captured (17 rows).
 *
 * Payment honesty - never fabricate Stripe transactions:
 *   - rows are keyed by a synthetic sessionId `cs_seed_<tranId>`;
 *   - they carry NO stripeEventId (no webhook ever produced them) and NO
 *     paymentIntentId (there is no PaymentIntent behind them), so an admin
 *     refund on a seeded refund_pending order fails cleanly with
 *     "This payment has no payment intent to refund" instead of pretending
 *     to move money through Stripe.
 *
 * Credentials are read ONLY from SEED_*_EMAIL / SEED_*_PASSWORD environment
 * variables (server/.env in development - see .env.example). The script
 * refuses to run when any of them is missing and never prints a password.
 *
 * Idempotency: every row is keyed (email / crop name / batch title / tranId /
 * session id) and written with $setOnInsert + upsert, so `npm run seed`
 * creates nothing on a second run.
 *
 * Usage:  npm run seed     (development database only - refuses NODE_ENV=production)
 */
import mongoose from "mongoose";
import env from "../src/config/env.js"; // loads server/.env before anything reads it
import { connectDB, disconnectDB, isDbConnected } from "../src/config/db.js";
import { getAuth } from "../src/config/betterauth.js";
import User from "../src/modules/user/model.js";
import Crop, { CROP_CATEGORIES } from "../src/modules/crop/model.js";
import Batch, { BATCH_STATUSES } from "../src/modules/batch/model.js";
import Order, { ORDER_STATUSES, PAYMENT_STATUSES } from "../src/modules/order/model.js";
import Payment from "../src/modules/payment/model.js";
import { isDistrict } from "../src/utils/districts.js";

/* ------------------------------------------------------------------ */
/* Accounts - credentials come from the environment, never from here.  */
/* ------------------------------------------------------------------ */

const ACCOUNTS = [
  {
    key: "admin",
    envKey: "SEED_ADMIN",
    name: "KrishiHaat Admin",
    role: "admin",
    phone: "01700000000",
    district: "Dhaka",
    address: "KrishiHaat HQ, Dhaka",
    farmName: "",
    verified: true,
  },
  {
    key: "op1",
    envKey: "SEED_OPERATOR1",
    name: "Rahim Uddin",
    role: "operator",
    phone: "01733000003",
    district: "Gazipur",
    address: "Kazir Bari, Kapasia, Gazipur",
    farmName: "Kazir Bari Organic Farm",
    verified: true,
  },
  {
    key: "op2",
    envKey: "SEED_OPERATOR2",
    name: "Karim Mia",
    role: "operator",
    phone: "01744000004",
    district: "Khulna",
    address: "Khulna Sadar, Khulna",
    farmName: "Padma Harvest Collective",
    verified: true,
  },
  {
    key: "op3",
    envKey: "SEED_OPERATOR3",
    name: "Jasim Uddin",
    role: "operator",
    phone: "01755000005",
    district: "Chattogram",
    address: "Rangunia, Chattogram",
    farmName: "Hill Tract Produce",
    // Unverified on purpose: exercises the "waiting for admin verification"
    // gate (requireVerified -> 403) on the operator endpoints.
    verified: false,
  },
  {
    key: "buyer1",
    envKey: "SEED_BUYER1",
    name: "Nusrat Jahan",
    role: "user",
    phone: "01711000001",
    district: "Dhaka",
    address: "House 42, Road 11, Dhanmondi, Dhaka",
    farmName: "",
    verified: false,
  },
  {
    key: "buyer2",
    envKey: "SEED_BUYER2",
    name: "Tanvir Ahmed",
    role: "user",
    phone: "01822000002",
    district: "Dhaka",
    address: "Flat B5, Banani DOHS, Dhaka",
    farmName: "",
    verified: false,
  },
];

/* ------------------------------------------------------------------ */
/* Crops - all 6 categories (Ginger is deactivated on purpose, so the  */
/* admin crop list shows the inactive state and no batch uses it).     */
/* ------------------------------------------------------------------ */

const CROPS = [
  {
    name: "Strawberry",
    category: "Fruit",
    season: "Winter (December - February)",
    description: "Sweet, fully ripened strawberries picked at dawn in Gazipur greenhouses.",
    isActive: true,
  },
  {
    name: "Himsagar Mango",
    category: "Fruit",
    season: "Summer (May - June)",
    description: "Fibreless, aromatic Himsagar mangoes from the Shibganj orchards.",
    isActive: true,
  },
  {
    name: "Tomato",
    category: "Vegetable",
    season: "Winter (November - February)",
    description: "Firm, deep-red tomatoes grown without ripening chemicals.",
    isActive: true,
  },
  {
    name: "Potato",
    category: "Vegetable",
    season: "Winter (December - March)",
    description: "Freshly lifted potatoes from the sandy soils of Jashore.",
    isActive: true,
  },
  {
    name: "Aman Paddy",
    category: "Rice & Grain",
    season: "Late monsoon (October - January)",
    description: "BRRI dhan28 aromatic aman paddy, sun-dried straight after harvest.",
    isActive: true,
  },
  {
    name: "Sundarban Honey",
    category: "Honey & Dairy",
    season: "Spring (February - April)",
    description: "Raw sidr honey gathered by licensed collectors in the Sundarbans.",
    isActive: true,
  },
  {
    name: "Rui Fish",
    category: "Fish",
    season: "Pond season (November - February)",
    description: "Freshwater rohu raised in natural pond ecosystems, harvested live.",
    isActive: true,
  },
  {
    name: "Hilsa",
    category: "Fish",
    season: "Monsoon (June - September)",
    description: "Padma hilsa, the national fish, caught and iced the same day.",
    isActive: true,
  },
  {
    name: "Turmeric",
    category: "Spice",
    season: "Winter harvest (December - February)",
    description: "High-curcumin turmeric rhizomes, field-dried and unpolished.",
    isActive: true,
  },
  {
    name: "Ginger",
    category: "Spice",
    season: "Winter (November - January)",
    description: "Young ginger from the hill districts - deactivated for the season.",
    isActive: false,
  },
];

/* ------------------------------------------------------------------ */
/* Batches - every status in the schema, one sold-out open batch, one  */
/* cancelled batch with money awaiting a refund.                       */
/* ------------------------------------------------------------------ */

const BATCHES = [
  {
    key: "b1",
    title: "Kazir Bari Strawberries - January Harvest",
    cropName: "Strawberry",
    operator: "op1",
    district: "Gazipur",
    harvestDate: "2027-01-20",
    totalKg: 300,
    pricePerKg: 380,
    minOrderKg: 5,
    deliveryCharge: 60,
    status: "open",
    description: "Plastic-tunnel strawberries, hand-picked the morning of dispatch.",
  },
  {
    key: "b2",
    title: "Himsagar Mango Pre-Order - Shibganj Orchard",
    cropName: "Himsagar Mango",
    operator: "op1",
    district: "Chapainawabganj",
    harvestDate: "2027-05-25",
    totalKg: 1200,
    pricePerKg: 150,
    minOrderKg: 10,
    deliveryCharge: 80,
    status: "open",
    description: "Tree-ripened Himsagar from 40-year-old orchard trees; picked at full colour.",
  },
  {
    key: "b3",
    title: "Winter Tomatoes - Bogura Fields",
    cropName: "Tomato",
    operator: "op1",
    district: "Bogura",
    harvestDate: "2027-01-10",
    totalKg: 500,
    pricePerKg: 90,
    minOrderKg: 5,
    deliveryCharge: 50,
    status: "open",
    description: "Field tomatoes from the Bogura belt - sold out within the first week.",
  },
  {
    key: "b4",
    title: "BRRI dhan28 Aman Rice - Dinajpur",
    cropName: "Aman Paddy",
    operator: "op1",
    district: "Dinajpur",
    harvestDate: "2027-01-05",
    totalKg: 2000,
    pricePerKg: 75,
    minOrderKg: 25,
    deliveryCharge: 120,
    status: "open",
    description: "Aman paddy from Dinajpur's flood-free belt, cleaned and graded on site.",
  },
  {
    key: "b8",
    title: "Turmeric - Bogura Winter Dry",
    cropName: "Turmeric",
    operator: "op1",
    district: "Bogura",
    harvestDate: "2026-12-10",
    totalKg: 600,
    pricePerKg: 180,
    minOrderKg: 5,
    deliveryCharge: 70,
    status: "dispatched",
    description: "Sun-dried turmeric in transit to buyers after a fully sold-out season.",
  },
  {
    key: "b11",
    title: "Late Tomatoes - Rangpur Sowing",
    cropName: "Tomato",
    operator: "op1",
    district: "Rangpur",
    harvestDate: "2027-02-01",
    totalKg: 400,
    pricePerKg: 85,
    minOrderKg: 5,
    deliveryCharge: 50,
    status: "cancelled",
    description: "Cancelled after a seedling disease scare - paid orders await refunds.",
  },
  {
    key: "b5",
    title: "Padma Rui Fish - Winter Pond Harvest",
    cropName: "Rui Fish",
    operator: "op2",
    district: "Khulna",
    harvestDate: "2027-02-15",
    totalKg: 800,
    pricePerKg: 420,
    minOrderKg: 10,
    deliveryCharge: 100,
    status: "open",
    description: "Natural-fed rohu from clay-bottom ponds, harvested and packed within a day.",
  },
  {
    key: "b6",
    title: "Sundarban Sidr Honey - Spring Collection",
    cropName: "Sundarban Honey",
    operator: "op2",
    district: "Khulna",
    harvestDate: "2027-03-10",
    totalKg: 150,
    pricePerKg: 950,
    minOrderKg: 1,
    deliveryCharge: 40,
    status: "open",
    description: "Single-origin sidr honey, raw and unheated, in sealed glass jars.",
  },
  {
    key: "b7",
    title: "Chandpur Hilsa - Monsoon Pre-Order",
    cropName: "Hilsa",
    operator: "op2",
    district: "Chandpur",
    harvestDate: "2027-06-20",
    totalKg: 400,
    pricePerKg: 2200,
    minOrderKg: 2,
    deliveryCharge: 150,
    status: "open",
    description: "Fresh monsoon hilsa from Chandpur landings, on ice within hours of the catch.",
  },
  {
    key: "b9",
    title: "Jashore Potatoes - Early Winter Release",
    cropName: "Potato",
    operator: "op2",
    district: "Jashore",
    harvestDate: "2026-12-05",
    totalKg: 1500,
    pricePerKg: 60,
    minOrderKg: 20,
    deliveryCharge: 90,
    status: "delivered",
    description: "Grade-A potatoes delivered to every pre-order buyer ahead of schedule.",
  },
  {
    key: "b10",
    title: "Mymensingh Rui - Autumn Pond Harvest",
    cropName: "Rui Fish",
    operator: "op2",
    district: "Mymensingh",
    harvestDate: "2026-11-20",
    totalKg: 500,
    pricePerKg: 400,
    minOrderKg: 10,
    deliveryCharge: 80,
    status: "delivered",
    description: "Autumn rohu catch, delivered live-on-ice; 200 kg remained unsold.",
  },
];

/* ------------------------------------------------------------------ */
/* Orders - deterministic tranIds; totals are recomputed from the      */
/* batch exactly like POST /orders does (R2: qty x price + delivery).  */
/* ------------------------------------------------------------------ */

const ORDERS = [
  { tranId: "KH-SEED-001", batch: "b1", buyer: "buyer1", quantityKg: 60, status: "confirmed", paymentStatus: "paid" },
  { tranId: "KH-SEED-002", batch: "b1", buyer: "buyer2", quantityKg: 60, status: "confirmed", paymentStatus: "paid" },
  { tranId: "KH-SEED-003", batch: "b1", buyer: "buyer1", quantityKg: 10, status: "pending", paymentStatus: "unpaid" },
  { tranId: "KH-SEED-004", batch: "b2", buyer: "buyer1", quantityKg: 200, status: "confirmed", paymentStatus: "paid" },
  { tranId: "KH-SEED-005", batch: "b2", buyer: "buyer2", quantityKg: 200, status: "confirmed", paymentStatus: "paid" },
  { tranId: "KH-SEED-006", batch: "b3", buyer: "buyer1", quantityKg: 300, status: "confirmed", paymentStatus: "paid" },
  { tranId: "KH-SEED-007", batch: "b3", buyer: "buyer2", quantityKg: 200, status: "confirmed", paymentStatus: "paid" },
  { tranId: "KH-SEED-008", batch: "b4", buyer: "buyer1", quantityKg: 100, status: "pending", paymentStatus: "unpaid" },
  { tranId: "KH-SEED-009", batch: "b4", buyer: "buyer2", quantityKg: 50, status: "failed", paymentStatus: "unpaid" },
  { tranId: "KH-SEED-010", batch: "b5", buyer: "buyer2", quantityKg: 150, status: "confirmed", paymentStatus: "paid" },
  { tranId: "KH-SEED-011", batch: "b5", buyer: "buyer1", quantityKg: 100, status: "confirmed", paymentStatus: "paid" },
  { tranId: "KH-SEED-012", batch: "b6", buyer: "buyer1", quantityKg: 35, status: "confirmed", paymentStatus: "paid" },
  { tranId: "KH-SEED-013", batch: "b6", buyer: "buyer2", quantityKg: 25, status: "confirmed", paymentStatus: "paid" },
  { tranId: "KH-SEED-014", batch: "b8", buyer: "buyer1", quantityKg: 350, status: "dispatched", paymentStatus: "paid" },
  { tranId: "KH-SEED-015", batch: "b8", buyer: "buyer2", quantityKg: 250, status: "dispatched", paymentStatus: "paid" },
  { tranId: "KH-SEED-016", batch: "b9", buyer: "buyer1", quantityKg: 800, status: "delivered", paymentStatus: "paid" },
  { tranId: "KH-SEED-017", batch: "b9", buyer: "buyer2", quantityKg: 700, status: "delivered", paymentStatus: "paid" },
  { tranId: "KH-SEED-018", batch: "b10", buyer: "buyer2", quantityKg: 300, status: "delivered", paymentStatus: "paid" },
  { tranId: "KH-SEED-019", batch: "b11", buyer: "buyer1", quantityKg: 120, status: "cancelled", paymentStatus: "refund_pending" },
  { tranId: "KH-SEED-020", batch: "b11", buyer: "buyer2", quantityKg: 80, status: "cancelled", paymentStatus: "refund_pending" },
];

/** Order statuses whose money was captured - they also reduce stock. */
const CAPTURED = ["paid", "refund_pending"];

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

/** Read the SEED_* credentials; fail fast (and clearly) when missing. */
function loadAccounts() {
  const missing = [];
  const accounts = ACCOUNTS.map((spec) => {
    const email = (process.env[`${spec.envKey}_EMAIL`] ?? "").trim();
    const password = process.env[`${spec.envKey}_PASSWORD`] ?? "";
    if (!email) missing.push(`${spec.envKey}_EMAIL`);
    if (!password) missing.push(`${spec.envKey}_PASSWORD`);
    return { ...spec, email, password };
  });

  if (missing.length > 0) {
    console.error("\n✖ Missing seed credentials in the environment (.env):");
    for (const key of missing) console.error(`    ${key}`);
    console.error(
      "  Add them to server/.env (copy the SEED_* block from .env.example)."
    );
    console.error("  The seed never hardcodes credentials.\n");
    process.exit(1);
  }
  return accounts;
}

/** Kg paid for on a batch - the same quantity the webhook subtracts. */
function paidKgFor(batchKey) {
  return ORDERS.filter(
    (o) => o.batch === batchKey && CAPTURED.includes(o.paymentStatus)
  ).reduce((sum, o) => sum + o.quantityKg, 0);
}

/**
 * Validate the static tables BEFORE touching the database, so a typo
 * fails loudly instead of inserting a half-consistent dataset.
 */
function validateSeedData(accounts) {
  const problems = [];
  const batchByKey = new Map(BATCHES.map((b) => [b.key, b]));
  const cropNames = new Set();
  const titles = new Set();
  const tranIds = new Set();

  const accountKeys = new Set(accounts.map((a) => a.key));
  const operatorKeys = new Set(
    accounts.filter((a) => a.role === "operator" && a.verified).map((a) => a.key)
  );

  for (const crop of CROPS) {
    if (cropNames.has(crop.name)) problems.push(`duplicate crop name "${crop.name}"`);
    cropNames.add(crop.name);
    if (!CROP_CATEGORIES.includes(crop.category)) {
      problems.push(`crop "${crop.name}" has unknown category "${crop.category}"`);
    }
  }

  for (const batch of BATCHES) {
    if (titles.has(batch.title)) problems.push(`duplicate batch title "${batch.title}"`);
    titles.add(batch.title);
    if (!cropNames.has(batch.cropName)) {
      problems.push(`batch "${batch.title}" references unknown crop "${batch.cropName}"`);
    }
    if (!operatorKeys.has(batch.operator)) {
      problems.push(`batch "${batch.title}" must belong to a verified operator`);
    }
    if (!isDistrict(batch.district)) {
      problems.push(`batch "${batch.title}" has invalid district "${batch.district}"`);
    }
    if (!BATCH_STATUSES.includes(batch.status)) {
      problems.push(`batch "${batch.title}" has unknown status "${batch.status}"`);
    }
    if (!(batch.totalKg >= 1) || !(batch.pricePerKg >= 1) || !(batch.minOrderKg >= 1)) {
      problems.push(`batch "${batch.title}" has invalid kg/price numbers`);
    }
    if (batch.minOrderKg > batch.totalKg) {
      problems.push(`batch "${batch.title}": minOrderKg > totalKg`);
    }
    if (!(batch.deliveryCharge >= 0)) {
      problems.push(`batch "${batch.title}" has a negative deliveryCharge`);
    }
    if (Number.isNaN(Date.parse(batch.harvestDate))) {
      problems.push(`batch "${batch.title}" has an unparsable harvestDate`);
    }
    const available = batch.totalKg - paidKgFor(batch.key);
    if (available < 0) {
      problems.push(`batch "${batch.title}" would have negative stock (${available} kg)`);
    }
  }

  for (const order of ORDERS) {
    if (tranIds.has(order.tranId)) problems.push(`duplicate tranId "${order.tranId}"`);
    tranIds.add(order.tranId);
    const batch = batchByKey.get(order.batch);
    if (!batch) {
      problems.push(`order ${order.tranId} references unknown batch key "${order.batch}"`);
      continue;
    }
    if (!accountKeys.has(order.buyer)) {
      problems.push(`order ${order.tranId} references unknown buyer "${order.buyer}"`);
    }
    if (!ORDER_STATUSES.includes(order.status)) {
      problems.push(`order ${order.tranId} has unknown status "${order.status}"`);
    }
    if (!PAYMENT_STATUSES.includes(order.paymentStatus)) {
      problems.push(`order ${order.tranId} has unknown paymentStatus "${order.paymentStatus}"`);
    }
    if (!(order.quantityKg >= batch.minOrderKg)) {
      problems.push(`order ${order.tranId} is below minOrderKg (${batch.minOrderKg} kg)`);
    }
  }

  if (problems.length > 0) {
    console.error("\n✖ Seed data is invalid - nothing was written:");
    for (const p of problems) console.error(`    - ${p}`);
    console.error("");
    process.exit(1);
  }
}

/* ------------------------------------------------------------------ */
/* Seeding                                                             */
/* ------------------------------------------------------------------ */

/**
 * Create the accounts through Better Auth (password hashing, accounts and
 * sessions), then promote admin/verified flags with Mongoose - the sign-up
 * hook forces role=user|operator and isVerified=false on every sign-up (R3).
 * Existing emails are skipped; the promotion is re-applied so re-runs stay
 * convergent without ever duplicating a user.
 */
async function seedUsers(auth, accounts) {
  let created = 0;
  let skipped = 0;
  const docs = new Map();

  for (const account of accounts) {
    const existing = await User.findOne({ email: account.email }).lean();

    if (existing) {
      skipped += 1;
    } else {
      try {
        await auth.api.signUpEmail({
          body: {
            name: account.name,
            email: account.email,
            password: account.password,
            // An admin signs up as a normal user first (the hook would strip
            // "admin" anyway) and is promoted right after.
            role: account.role === "admin" ? "user" : account.role,
            phone: account.phone,
            district: account.district,
            address: account.address,
            ...(account.farmName ? { farmName: account.farmName } : {}),
          },
        });
      } catch (err) {
        const reason = err?.body?.message || err?.message || String(err);
        throw new Error(`sign-up failed for ${account.email}: ${reason}`);
      }
      created += 1;
    }

    // Privileged flags - Mongoose writes bypass the Better Auth hook, which
    // is exactly how PATCH /api/admin/users/:id/verify works today.
    const promote = {};
    if (account.role === "admin") promote.role = "admin";
    if (account.verified) promote.isVerified = true;
    if (Object.keys(promote).length > 0) {
      await User.updateOne({ email: account.email }, { $set: promote });
    }

    const doc = await User.findOne({ email: account.email }).lean();
    if (!doc) throw new Error(`user ${account.email} disappeared after sign-up`);
    docs.set(account.key, doc);
  }

  return { created, skipped, docs };
}

/** Upsert every crop by its unique name. */
async function seedCrops() {
  let created = 0;
  let skipped = 0;
  const docs = new Map();

  for (const crop of CROPS) {
    const res = await Crop.updateOne(
      { name: crop.name },
      { $setOnInsert: { ...crop } },
      { upsert: true }
    );
    if (res.upsertedCount > 0) created += 1;
    else skipped += 1;

    const doc = await Crop.findOne({ name: crop.name }).lean();
    if (!doc) throw new Error(`crop ${crop.name} missing after upsert`);
    docs.set(crop.name, doc);
  }

  return { created, skipped, docs };
}

/**
 * Upsert every batch by its title. availableKg is written ONLY on insert
 * (totalKg - kg paid), so re-runs never clobber stock that real webhook
 * payments may have changed since the first seed.
 */
async function seedBatches(cropDocs, userDocs) {
  let created = 0;
  let skipped = 0;
  const docs = new Map();

  for (const def of BATCHES) {
    const crop = cropDocs.get(def.cropName);
    const operator = userDocs.get(def.operator);
    if (!crop || !operator) {
      throw new Error(`batch "${def.title}" is missing its crop or operator`);
    }

    const res = await Batch.updateOne(
      { title: def.title },
      {
        $setOnInsert: {
          cropId: crop._id,
          // Denormalized copies, exactly like createBatch (plan 6.3).
          cropName: crop.name,
          category: crop.category,
          title: def.title,
          description: def.description,
          image: crop.image ?? "",
          district: def.district,
          harvestDate: new Date(def.harvestDate),
          totalKg: def.totalKg,
          availableKg: def.totalKg - paidKgFor(def.key),
          pricePerKg: def.pricePerKg,
          minOrderKg: def.minOrderKg,
          deliveryCharge: def.deliveryCharge,
          status: def.status,
          operatorName: operator.name ?? "",
          operatorEmail: operator.email,
          farmName: operator.farmName ?? "",
        },
      },
      { upsert: true }
    );
    if (res.upsertedCount > 0) created += 1;
    else skipped += 1;

    const doc = await Batch.findOne({ title: def.title }).lean();
    if (!doc) throw new Error(`batch "${def.title}" missing after upsert`);
    docs.set(def.key, doc);
  }

  return { created, skipped, docs };
}

/** Upsert the sample orders by their deterministic tranId. */
async function seedOrders(batchDocs, userDocs) {
  let created = 0;
  let skipped = 0;

  for (const def of ORDERS) {
    const batch = batchDocs.get(def.batch);
    const buyer = userDocs.get(def.buyer);
    if (!batch || !buyer) {
      throw new Error(`order ${def.tranId} is missing its batch or buyer`);
    }

    // R2: the total is recomputed from the batch, never taken from a table
    // that could drift out of sync with the batch document.
    const deliveryCharge = batch.deliveryCharge ?? 0;
    const totalAmount = def.quantityKg * batch.pricePerKg + deliveryCharge;

    const res = await Order.updateOne(
      { tranId: def.tranId },
      {
        $setOnInsert: {
          batchId: batch._id,
          // Denormalized copies from the batch (plan 6.4).
          batchTitle: batch.title,
          cropName: batch.cropName,
          image: batch.image ?? "",
          harvestDate: batch.harvestDate,
          operatorEmail: batch.operatorEmail,
          farmName: batch.farmName ?? "",
          // Buyer identity from the account, as if it came from the JWT (R3).
          buyerName: buyer.name ?? "",
          buyerEmail: buyer.email,
          buyerPhone: buyer.phone ?? "",
          deliveryAddress: buyer.address ?? "",
          deliveryDistrict: buyer.district ?? "",
          quantityKg: def.quantityKg,
          pricePerKg: batch.pricePerKg,
          deliveryCharge,
          totalAmount,
          status: def.status,
          paymentStatus: def.paymentStatus,
          tranId: def.tranId,
        },
      },
      { upsert: true }
    );
    if (res.upsertedCount > 0) created += 1;
    else skipped += 1;
  }

  return { created, skipped };
}

/**
 * Payment rows for every seeded order whose money was captured.
 *
 * Honesty rules (see file header): synthetic sessionId, NO stripeEventId,
 * NO paymentIntentId - a demo record, not a Stripe transaction.
 */
async function seedPayments() {
  const orders = await Order.find({
    tranId: { $in: ORDERS.map((o) => o.tranId) },
    paymentStatus: { $in: CAPTURED },
  }).lean();

  let created = 0;
  let skipped = 0;

  for (const order of orders) {
    const sessionId = `cs_seed_${order.tranId}`;
    const res = await Payment.updateOne(
      { sessionId },
      {
        $setOnInsert: {
          orderId: order._id,
          batchId: order.batchId,
          tranId: order.tranId,
          sessionId,
          // paymentIntentId intentionally omitted (model default ""): there
          // is no Stripe PaymentIntent to refund behind a seed row.
          // stripeEventId intentionally omitted: no webhook produced it.
          amount: order.totalAmount,
          currency: "bdt",
          status: "VALID",
          paymentMethod: "card",
          buyerEmail: order.buyerEmail,
          operatorEmail: order.operatorEmail,
          cropName: order.cropName,
        },
      },
      { upsert: true }
    );
    if (res.upsertedCount > 0) created += 1;
    else skipped += 1;
  }

  return { created, skipped };
}

/* ------------------------------------------------------------------ */
/* Verification + report                                               */
/* ------------------------------------------------------------------ */

function pct(counts) {
  return counts.map((c) => `${c._id} ${c.count}`).join(", ");
}

/** Assert the assignment's seed requirements against the live database. */
async function verify() {
  const seedTranIds = ORDERS.map((o) => o.tranId);
  const seedOrderIds = await Order.distinct("_id", { tranId: { $in: seedTranIds } });
  const [
    cropCount,
    batchCount,
    orderCount,
    paymentCount,
    verifiedOperators,
    buyers,
    batchStatuses,
    soldOutOpen,
    negativeStock,
    capturedOrders,
    capturedWithPayment,
    orphanPayments,
  ] = await Promise.all([
    Crop.countDocuments({}),
    Batch.countDocuments({}),
    Order.countDocuments({}),
    Payment.countDocuments({}),
    User.countDocuments({ role: "operator", isVerified: true }),
    User.countDocuments({ role: "user" }),
    Batch.distinct("status"),
    Batch.countDocuments({ status: "open", availableKg: 0 }),
    Batch.countDocuments({ availableKg: { $lt: 0 } }),
    Order.countDocuments({ tranId: { $in: seedTranIds }, paymentStatus: { $in: CAPTURED } }),
    Payment.countDocuments({
      tranId: { $in: seedTranIds },
      status: "VALID",
      stripeEventId: { $exists: false },
    }),
    Payment.countDocuments({
      sessionId: { $regex: "^cs_seed_" },
      orderId: { $nin: seedOrderIds },
    }),
  ]);

  const checks = [
    [cropCount >= 8, `${cropCount} crops (>= 8 required)`],
    [batchCount >= 10, `${batchCount} batches (>= 10 required)`],
    [
      BATCH_STATUSES.every((s) => batchStatuses.includes(s)),
      `batch statuses present: ${BATCH_STATUSES.filter((s) => batchStatuses.includes(s)).join(", ")}`,
    ],
    [soldOutOpen >= 1, `${soldOutOpen} sold-out open batch`],
    [verifiedOperators >= 2, `${verifiedOperators} verified operators (>= 2 required)`],
    [buyers >= 2, `${buyers} buyer accounts (>= 2 required)`],
    [orderCount >= 10, `${orderCount} sample orders`],
    [paymentCount >= 1, `${paymentCount} payment records`],
    [negativeStock === 0, `${negativeStock} batches with negative stock`],
    [
      capturedOrders === capturedWithPayment,
      `${capturedWithPayment}/${capturedOrders} captured orders have a VALID seed payment (no Stripe event claimed)`,
    ],
    [orphanPayments === 0, `${orphanPayments} seed payments without an order`],
  ];

  console.log("\nVerification");
  let failed = 0;
  for (const [ok, label] of checks) {
    if (ok) console.log(`  ✓ ${label}`);
    else {
      console.log(`  ✖ ${label}`);
      failed += 1;
    }
  }
  return failed === 0;
}

async function report(counters, accounts) {
  const [batchStatuses, orderPayments, userRoles] = await Promise.all([
    Batch.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
    Order.aggregate([
      { $group: { _id: "$paymentStatus", count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    User.aggregate([{ $group: { _id: "$role", count: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
  ]);

  console.log("\nSeed summary (created / skipped on this run)");
  console.log(`  users     ${counters.users.created} / ${counters.users.skipped}   ${pct(userRoles)}`);
  console.log(`  crops     ${counters.crops.created} / ${counters.crops.skipped}`);
  console.log(`  batches   ${counters.batches.created} / ${counters.batches.skipped}   ${pct(batchStatuses)}`);
  console.log(`  orders    ${counters.orders.created} / ${counters.orders.skipped}   ${pct(orderPayments)}`);
  console.log(
    `  payments  ${counters.payments.created} / ${counters.payments.skipped}   ` +
      "VALID rows with synthetic cs_seed_* session ids - no Stripe transactions fabricated"
  );
  console.log("\nSample accounts (passwords come from SEED_* env vars - never printed):");
  for (const account of accounts) {
    const flags = [
      account.role,
      account.role === "operator" ? (account.verified ? "verified" : "UNVERIFIED") : null,
    ]
      .filter(Boolean)
      .join(", ");
    console.log(`  ${account.email.padEnd(32)} ${flags}`);
  }
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main() {
  if (env.isProduction) {
    console.error("✖ Refusing to seed a production database (NODE_ENV=production).");
    process.exit(1);
  }

  const accounts = loadAccounts();
  validateSeedData(accounts);

  await connectDB();
  if (!isDbConnected()) {
    throw new Error("MongoDB is not connected - check MONGODB_URI and that mongod is running");
  }
  const auth = getAuth();
  if (!auth) throw new Error("Better Auth could not start against the connected database");

  console.log(`✓ Seeding database "${mongoose.connection.name}"...`);

  const users = await seedUsers(auth, accounts);
  const crops = await seedCrops();
  const batches = await seedBatches(crops.docs, users.docs);
  const orders = await seedOrders(batches.docs, users.docs);
  const payments = await seedPayments();

  await report({ users, crops, batches, orders, payments }, accounts);

  const ok = await verify();
  if (!ok) {
    throw new Error("seed verification failed - see the ✖ lines above");
  }
  console.log("\n✓ Seed complete and verified.");
}

main()
  .catch((err) => {
    console.error(`\n✖ ${err.message || err}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDB();
  });
