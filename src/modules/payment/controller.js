/**
 * Payment controllers - thin: parse input, call the service, respond.
 *
 * The webhook controller is the exception that proves the rule: it owns
 * only signature mapping (400) and the fast-200 contract with Stripe.
 */
import { ok } from "../../utils/respond.js";
import * as paymentService from "./service.js";

/** POST /api/payment/webhook - raw body + stripe-signature (plan 9). */
export async function webhook(req, res, next) {
  // app.js mounted express.raw BEFORE the JSON parser, so req.body is a
  // Buffer of the exact bytes Stripe signed.
  const raw = Buffer.isBuffer(req.body)
    ? req.body
    : Buffer.from(typeof req.body === "string" ? req.body : JSON.stringify(req.body ?? ""));

  let event;
  try {
    event = paymentService.parseWebhookEvent(raw, req.headers["stripe-signature"]);
  } catch (err) {
    return next(err); // ApiError 400 - unsigned/invalid payloads are never processed
  }

  try {
    const result = await paymentService.handleWebhookEvent(event);
    // 200 fast on every processed/ignored event - anything else makes
    // Stripe retry (plan 9.3). Unexpected errors fall through as 500.
    return res.status(200).json({ received: true, ...result });
  } catch (err) {
    return next(err);
  }
}

/** GET /api/payment/session?session_id= - display-only, owner only. */
export async function session(req, res, next) {
  try {
    const data = await paymentService.getCheckoutSessionForUser(
      req.user,
      req.query.session_id
    );
    return ok(res, data); // { success, session, order }
  } catch (err) {
    return next(err);
  }
}

/** POST /api/payment/refunds { orderId } - admin refund (plan 9.4). */
export async function refund(req, res, next) {
  try {
    const payment = await paymentService.refundOrder(req.body?.orderId);
    return ok(res, { payment });
  } catch (err) {
    return next(err);
  }
}

/** GET /api/payments/my - own payment history. */
export async function my(req, res, next) {
  try {
    const result = await paymentService.listMyPayments(req.user, {
      status: req.query.status,
    });
    return ok(res, result); // { success, payments, total }
  } catch (err) {
    return next(err);
  }
}

/** GET /api/admin/payments?status= - all transactions + valid revenue. */
export async function adminList(req, res, next) {
  try {
    const result = await paymentService.listAdminPayments({
      status: req.query.status,
    });
    return ok(res, result); // { success, payments, total, revenue }
  } catch (err) {
    return next(err);
  }
}
