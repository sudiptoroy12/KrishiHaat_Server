/**
 * Payment Mongoose model — collection: `payments` (one of the 5 application collections).
 * Schema is defined here when the payment feature is implemented:
 * orderId, batchId, tranId, valId (valid payments only), amount, currency 'BDT',
 * status enum (VALID|FAILED|CANCELLED), cardType,
 * buyerEmail/operatorEmail/cropName (copied for history & analytics), createdAt
 * (Implemented in a later phase.)
 */
module.exports = {};
