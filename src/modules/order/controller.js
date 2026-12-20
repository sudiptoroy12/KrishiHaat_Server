/**
 * Order controllers - thin: parse input, call the service, respond.
 */
import { created, ok } from "../../utils/respond.js";
import * as orderService from "./service.js";

/** POST /api/orders - pending order + Stripe Checkout url (plan 9.1). */
export async function create(req, res, next) {
  try {
    const result = await orderService.createOrder(req.user, req.body ?? {});
    return created(res, result); // { success, url, order }
  } catch (err) {
    return next(err);
  }
}

/** GET /api/orders/my?status= - own orders. */
export async function listMine(req, res, next) {
  try {
    const result = await orderService.listMyOrders(req.user, {
      status: req.query.status,
    });
    return ok(res, result); // { success, orders, total }
  } catch (err) {
    return next(err);
  }
}

/** GET /api/orders/:id - single order (owner only). */
export async function get(req, res, next) {
  try {
    const order = await orderService.getOrder(req.user, req.params.id);
    return ok(res, { order });
  } catch (err) {
    return next(err);
  }
}
