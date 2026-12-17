/**
 * Order Mongoose model — collection: `orders` (one of the 5 application collections).
 * Schema is defined here when the order feature is implemented:
 * batchId + denormalized batch fields, buyer fields, quantityKg, pricePerKg,
 * deliveryCharge, totalAmount (server-calculated), status enum
 * (pending|confirmed|dispatched|delivered|failed|cancelled),
 * paymentStatus enum (unpaid|paid|refund_pending), tranId (unique), createdAt
 * (Implemented in a later phase.)
 */
module.exports = {};
