/**
 * ImgBB upload service - the ONLY module that talks to ImgBB.
 *
 * Reusable by every feature that needs an image URL (batch photos,
 * profile avatars, ...):
 *
 *   const url = await uploadToImgBB({ image }); // https://i.ibb.co/...
 *
 * Contract:
 *  - `image` is either an http(s) URL (ImgBB fetches it server-side) or a
 *    `data:image/...;base64,` data URL (decoded here and uploaded as bytes);
 *  - ONLY the returned ImgBB URL is persisted - MongoDB stores the URL,
 *    never the bytes and never anything else;
 *  - IMGBB_API_KEY never leaves the server: it is attached to the outbound
 *    ImgBB request only and is never echoed into responses or logs.
 *
 * Failures become ApiErrors (400 bad input / 503 not configured /
 * 502 provider trouble) so they flow through the centralized handler.
 */
import env from "../config/env.js";
import ApiError from "../utils/apiError.js";

/** Mime types we accept - deliberately narrow (ImgBB would take more). */
const ALLOWED_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);

/** Hard cap per upload (ImgBB allows 32MB; we are far more conservative). */
const MAX_BYTES = 10 * 1024 * 1024;

/** True when a real (non-placeholder) ImgBB key is configured. */
export function isImgBBConfigured() {
  return Boolean(env.IMGBB_API_KEY) && !env.IMGBB_API_KEY.startsWith("your-");
}

/**
 * Upload one image to ImgBB and return its CDN URL.
 *
 * @param {{ image: string, name?: string }} input
 *   image - data URL (data:image/...;base64,...) or http(s) URL
 *   name  - optional file-name hint forwarded to ImgBB
 * @returns {Promise<string>} the ImgBB-hosted URL (data.url)
 * @throws {ApiError} 400 invalid input, 503 not configured, 502 upload failed
 */
export async function uploadToImgBB({ image, name }) {
  if (typeof image !== "string" || image.trim().length === 0) {
    throw new ApiError(400, "Image is required");
  }
  const value = image.trim();

  const form = new FormData();

  if (value.startsWith("data:")) {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(
      value
    );
    if (!match) {
      throw new ApiError(400, "Image must be a valid base64 data URL or an http(s) URL");
    }
    const mimeType = match[1].toLowerCase();
    if (!ALLOWED_TYPES.has(mimeType)) {
      throw new ApiError(400, "Image must be a JPEG, PNG, WebP, GIF or AVIF file");
    }
    const bytes = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
    if (bytes.length === 0) {
      throw new ApiError(400, "Image data is empty");
    }
    if (bytes.length > MAX_BYTES) {
      throw new ApiError(400, "Image must be 10MB or smaller");
    }
    // ImgBB accepts raw base64 in the `image` field (no data: prefix).
    form.append("image", bytes.toString("base64"));
  } else if (/^https?:\/\//i.test(value)) {
    if (value.length > 2000) {
      throw new ApiError(400, "Image URL is too long");
    }
    form.append("image", value);
  } else {
    throw new ApiError(400, "Image must be a base64 data URL or an http(s) URL");
  }

  if (!isImgBBConfigured()) {
    throw new ApiError(503, "Image uploads are not configured on this server");
  }
  if (name) {
    form.append("name", String(name).slice(0, 100));
  }

  let response;
  try {
    // The key travels ONLY here - outbound to ImgBB, never echoed back.
    response = await fetch(
      `${env.IMGBB_API_URL}/1/upload?key=${encodeURIComponent(env.IMGBB_API_KEY)}`,
      { method: "POST", body: form, signal: AbortSignal.timeout(30_000) }
    );
  } catch {
    throw new ApiError(502, "Could not reach the image host - please try again");
  }

  const payload = await response.json().catch(() => null);
  const url = payload?.data?.url ?? payload?.data?.display_url;

  if (!response.ok || payload?.success !== true || typeof url !== "string") {
    // Status only - the payload can echo request details, the key cannot.
    console.warn(`[imgbb] upload failed (http ${response.status})`);
    throw new ApiError(502, "Image upload failed - please try again");
  }
  return url;
}
