/**
 * Upload service - turns an uploaded image into a hosted ImgBB URL.
 *
 * The ONLY thing persisted by callers is the returned URL; the bytes and
 * the ImgBB key stay server-side (see services/imgbb.js).
 */
import { uploadToImgBB } from "../../services/imgbb.js";
import { optionalString } from "../../utils/validate.js";
import ApiError from "../../utils/apiError.js";

/**
 * POST /api/uploads/image - body { image: dataURL | httpsURL } -> { url }.
 *
 * `image` is capped at ~14M chars (base64 of 10MB) to match the service's
 * byte cap before any ImgBB call is attempted.
 */
export async function uploadImage(body) {
  const image = optionalString(body, "image", { max: 14_000_000 });
  if (image === undefined) {
    throw new ApiError(400, "Image is required");
  }
  const url = await uploadToImgBB({ image });
  return { url };
}
