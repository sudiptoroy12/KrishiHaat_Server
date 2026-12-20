/**
 * Stats service - MongoDB aggregation pipelines ($match, $group, $sum,
 * $lookup) for the three dashboards (plan 5, 13).
 *
 * Rules:
 *  - every number is computed SERVER-SIDE from the collections; nothing
 *    is ever taken from a request body (R2/R4);
 *  - user/operator numbers are always scoped by the JWT email - no
 *    cross-user reads (R3);
 *  - revenue is derived from VALID payments only, and money that has
 *    been refunded is excluded (plan 9.4);
 *  - no model: this module must never create a collection (R1).
 */
import Order from "../order/model.js";
import Payment from "../payment/model.js";
import Batch from "../batch/model.js";
import User from "../user/model.js";

/** Orders whose stock was confirmed by the webhook but not delivered yet. */
const ACTIVE_ORDER_STATUSES = ["confirmed", "dispatched"];

/**
 * Global valid-revenue KPI shared by the admin dashboard and
 * GET /admin/payments: VALID rows whose refund never completed.
 */
async function validRevenuePipeline(match = {}) {
  const rows = await Payment.aggregate([
    { $match: { status: "VALID", refundStatus: { $ne: "succeeded" }, ...match } },
    { $group: { _id: null, revenue: { $sum: "$amount" }, count: { $sum: 1 } } },
  ]);
  return { revenue: rows[0]?.revenue ?? 0, count: rows[0]?.count ?? 0 };
}

/**
 * GET /user/stats - own dashboard KPIs (plan 13).
 *   totalOrders    - every order the buyer ever placed
 *   activeOrders   - confirmed + dispatched (still in the pipeline)
 *   totalKg        - kg actually purchased (captured money only)
 *   totalSpent     - BDT captured, refunded orders excluded
 */
export async function userStats(user) {
  const [totals, byStatus] = await Promise.all([
    Order.aggregate([
      { $match: { buyerEmail: user.email } },
      {
        $group: {
          _id: null,
          totalOrders: { $sum: 1 },
          // Purchased = money was captured (refund_pending still holds the
          // money; refunded gave it back, so both stay out/in accordingly).
          totalKg: {
            $sum: {
              $cond: [{ $in: ["$paymentStatus", ["paid", "refund_pending"]] }, "$quantityKg", 0],
            },
          },
          totalSpent: {
            $sum: {
              $cond: [{ $in: ["$paymentStatus", ["paid", "refund_pending"]] }, "$totalAmount", 0],
            },
          },
        },
      },
    ]),
    Order.aggregate([
      { $match: { buyerEmail: user.email, status: { $in: ACTIVE_ORDER_STATUSES } } },
      { $group: { _id: null, activeOrders: { $sum: 1 } } },
    ]),
  ]);

  return {
    totalOrders: totals[0]?.totalOrders ?? 0,
    activeOrders: byStatus[0]?.activeOrders ?? 0,
    totalKg: totals[0]?.totalKg ?? 0,
    totalSpent: totals[0]?.totalSpent ?? 0,
  };
}

/**
 * GET /operator/stats - own batches only (plan 13).
 *   totalBatches / openBatches - from the operator's batch documents
 *   kgSold    - totalKg - availableKg; availableKg only ever shrinks
 *               after a webhook-verified payment (plan 9.2), so this is
 *               webhook-truth sales, never a client number
 *   revenue   - VALID payments on this operator's batches, minus refunds
 */
export async function operatorStats(user) {
  const [batchTotals, revenue] = await Promise.all([
    Batch.aggregate([
      { $match: { operatorEmail: user.email } },
      {
        $group: {
          _id: null,
          totalBatches: { $sum: 1 },
          openBatches: { $sum: { $cond: [{ $eq: ["$status", "open"] }, 1, 0] } },
          kgSold: { $sum: { $subtract: ["$totalKg", "$availableKg"] } },
        },
      },
    ]),
    validRevenuePipeline({ operatorEmail: user.email }),
  ]);

  return {
    totalBatches: batchTotals[0]?.totalBatches ?? 0,
    openBatches: batchTotals[0]?.openBatches ?? 0,
    kgSold: batchTotals[0]?.kgSold ?? 0,
    revenue: revenue.revenue,
  };
}

/** Last 12 calendar months, oldest first, zero-filled for the chart. */
function ordersPerMonthSeries(months) {
  const now = new Date();
  const series = [];
  for (let i = months - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    series.push({ month, orders: 0 });
  }
  return series;
}

/**
 * GET /admin/stats - platform KPIs + the single aggregation chart
 * (plan 13: orders per month).
 */
export async function adminStats() {
  const since = new Date();
  since.setUTCDate(1);
  since.setUTCHours(0, 0, 0, 0);
  since.setUTCMonth(since.getUTCMonth() - 11); // 12 months including this one

  const [users, batches, revenue, monthly] = await Promise.all([
    User.aggregate([
      {
        $group: {
          _id: null,
          totalUsers: { $sum: 1 },
          totalOperators: { $sum: { $cond: [{ $eq: ["$role", "operator"] }, 1, 0] } },
          pendingOperators: {
            $sum: { $cond: [{ $and: [{ $eq: ["$role", "operator"] }, { $eq: ["$isVerified", false] }] }, 1, 0] },
          },
        },
      },
    ]),
    Batch.aggregate([{ $group: { _id: null, totalBatches: { $sum: 1 } } }]),
    validRevenuePipeline(),
    Order.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: {
            year: { $year: "$createdAt" },
            month: { $month: "$createdAt" },
          },
          orders: { $sum: 1 },
        },
      },
      { $sort: { "_id.year": 1, "_id.month": 1 } },
    ]),
  ]);

  // Zero-fill so every month appears on the axis, even empty ones.
  const series = ordersPerMonthSeries(12);
  for (const row of monthly) {
    const key = `${row._id.year}-${String(row._id.month).padStart(2, "0")}`;
    const slot = series.find((s) => s.month === key);
    if (slot) slot.orders = row.orders;
  }

  return {
    totalUsers: users[0]?.totalUsers ?? 0,
    totalOperators: users[0]?.totalOperators ?? 0,
    pendingOperators: users[0]?.pendingOperators ?? 0,
    totalBatches: batches[0]?.totalBatches ?? 0,
    revenue: revenue.revenue,
    ordersPerMonth: series,
  };
}
