/**
 * Stripe Checkout helpers (server-side only, TEST MODE).
 * Owns: the Stripe client, Checkout Session creation, webhook signature
 * verification and refund creation. Every amount here is computed from the
 * ORDER document (never from a request body) - R2/R4.
 *
 * Stripe amounts are integer minor units: BDT x 100 (poisha).
 */
import Stripe from "stripe";
import env from "./env.js";

let stripeClient = null;

/** Lazy Stripe client - constructing it performs no network I/O. */
export function getStripe() {
  if (!stripeClient) {
    const options = {};
    // Local endpoint override (stripe-mock / the test suite's mock Stripe).
    if (env.STRIPE_API_HOST) {
      options.host = env.STRIPE_API_HOST;
      options.port = env.STRIPE_API_PORT || 443;
      options.protocol =
        env.STRIPE_API_PROTOCOL || (options.port === 443 ? "https" : "http");
    }
    stripeClient = new Stripe(env.STRIPE_SECRET_KEY, options);
  }
  return stripeClient;
}

/** BDT -> Stripe minor units (integer poisha). */
export function toMinorUnits(bdtAmount) {
  return Math.round(Number(bdtAmount) * 100);
}

/**
 * Create the hosted Checkout Session for a pending order.
 * Amount, currency and metadata come from the server-side order document.
 */
export async function createCheckoutSession({ order }) {
  const stripe = getStripe();

  return stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [
      {
        price_data: {
          currency: env.STRIPE_CURRENCY,
          unit_amount: toMinorUnits(order.totalAmount),
          product_data: {
            name: `Pre-order: ${order.batchTitle}`,
            description: `${order.quantityKg} kg x BDT ${order.pricePerKg} + delivery BDT ${order.deliveryCharge}`,
          },
        },
        quantity: 1,
      },
    ],
    // Stripe echoes these back on the webhook - we match them against the DB.
    metadata: {
      orderId: String(order._id),
      tranId: order.tranId,
      batchId: String(order.batchId),
    },
    client_reference_id: order.tranId,
    customer_email: order.buyerEmail,
    success_url: `${env.CLIENT_PAYMENT_SUCCESS_URL}?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: env.CLIENT_PAYMENT_CANCEL_URL,
  });
}

/**
 * Verify the `stripe-signature` header against the raw request body.
 * Throws when the signature is missing/invalid - the caller maps that to 400.
 */
export function constructWebhookEvent(rawBody, signature) {
  const stripe = getStripe();
  return stripe.webhooks.constructEvent(rawBody, signature, env.STRIPE_WEBHOOK_SECRET);
}

/** Re-read a Checkout Session from Stripe (server-side truth, display only). */
export function retrieveCheckoutSession(sessionId, options) {
  return getStripe().checkout.sessions.retrieve(sessionId, options);
}

/** Create a refund for a verified payment (admin-triggered, test mode). */
export function createRefund({ paymentIntentId, amountBdt, orderId, idempotencyKey }) {
  return getStripe().refunds.create(
    {
      payment_intent: paymentIntentId,
      amount: toMinorUnits(amountBdt),
      metadata: { orderId: String(orderId) },
    },
    { idempotencyKey }
  );
}
