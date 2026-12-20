/**
 * Request validation helpers - small, dependency-free and consistent.
 * Every helper throws ApiError(400, "<Field> <problem>") so all validation
 * failures leave through the centralized error handler with one JSON shape.
 */
import mongoose from "mongoose";
import ApiError from "./apiError.js";

function label(field) {
  // "deliveryDistrict" -> "Delivery district"
  return field
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());
}

/** Required non-empty string (after trim), with optional length caps. */
export function requireString(body, field, { min = 1, max = 500 } = {}) {
  const value = body?.[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ApiError(400, `${label(field)} is required`);
  }
  const trimmed = value.trim();
  if (trimmed.length < min) {
    throw new ApiError(400, `${label(field)} must be at least ${min} characters`);
  }
  if (trimmed.length > max) {
    throw new ApiError(400, `${label(field)} must be at most ${max} characters`);
  }
  return trimmed;
}

/** Optional string - returns undefined when absent, validates when present. */
export function optionalString(body, field, { min = 1, max = 500 } = {}) {
  const value = body?.[field];
  if (value === undefined || value === null || value === "") return undefined;
  return requireString(body, field, { min, max });
}

/**
 * Required number. Options: min, max, int (whole numbers only).
 * Numeric strings from forms are accepted and converted.
 */
export function requireNumber(body, field, { min, max, int = false } = {}) {
  const raw = body?.[field];
  const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ApiError(400, `${label(field)} must be a number`);
  }
  if (int && !Number.isInteger(value)) {
    throw new ApiError(400, `${label(field)} must be a whole number`);
  }
  if (min !== undefined && value < min) {
    throw new ApiError(400, `${label(field)} must be at least ${min}`);
  }
  if (max !== undefined && value > max) {
    throw new ApiError(400, `${label(field)} must be at most ${max}`);
  }
  return value;
}

/** Optional number - returns undefined when absent/empty. */
export function optionalNumber(body, field, options = {}) {
  const raw = body?.[field];
  if (raw === undefined || raw === null || raw === "") return undefined;
  return requireNumber(body, field, options);
}

/** Value must be one of the allowed enum values. */
export function requireEnum(value, allowed, field) {
  if (!allowed.includes(value)) {
    throw new ApiError(400, `${label(field)} must be one of: ${allowed.join(", ")}`);
  }
  return value;
}

/** Optional enum - undefined when absent. */
export function optionalEnum(value, allowed, field) {
  if (value === undefined || value === null || value === "") return undefined;
  return requireEnum(value, allowed, field);
}

/** A string that must be a valid MongoDB ObjectId. */
export function requireId(value, field = "id") {
  if (typeof value !== "string" || !mongoose.isValidObjectId(value)) {
    throw new ApiError(400, `${label(field)} must be a valid id`);
  }
  return value;
}

/** ISO date string (or Date) -> Date; rejects anything unparseable. */
export function requireDate(value, field) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ApiError(400, `${label(field)} must be a valid date`);
  }
  return date;
}

/** Required boolean (accepts real booleans and "true"/"false" strings). */
export function requireBoolean(value, field) {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw new ApiError(400, `${label(field)} must be true or false`);
}
