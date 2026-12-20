/**
 * Unique transaction id generator for orders (e.g. "KH-1A2B3C4D5E6F").
 * Uniqueness is enforced by the unique index on orders.tranId; this
 * generator makes collisions practically impossible.
 */
import { randomBytes } from "node:crypto";

export default function generateTranId() {
  return `KH-${randomBytes(6).toString("hex").toUpperCase()}`;
}
