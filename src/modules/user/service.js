/**
 * User service - profile whitelist rules and admin user management.
 *
 * Security rules enforced here (plan 6.4 / 13):
 *  - profile updates go through an explicit field whitelist: email, role and
 *    isVerified can NEVER be written from a profile payload (R3);
 *  - every lookup is by the email from the verified JWT - never by a value
 *    supplied in the request (ownership rule);
 *  - admin list/verify operate on ids but only after verifyAdmin passed.
 */
import User from "./model.js";
import ApiError from "../../utils/apiError.js";
import { signToken } from "../../utils/jwt.js";
import { getAuth, } from "../../config/betterauth.js";
import { fromNodeHeaders } from "better-auth/node";
import { optionalString, requireBoolean, requireId } from "../../utils/validate.js";
import { isDistrict } from "../../utils/districts.js";

/** Public projection - auth infrastructure fields are never exposed. */
export function publicUser(doc) {
  if (!doc) return null;
  return {
    _id: String(doc._id),
    name: doc.name ?? "",
    email: doc.email,
    image: doc.image ?? "",
    role: doc.role || "user",
    phone: doc.phone ?? "",
    district: doc.district ?? "",
    address: doc.address ?? "",
    farmName: doc.farmName ?? "",
    isVerified: Boolean(doc.isVerified),
    createdAt: doc.createdAt,
  };
}

/** Escape regex metacharacters so user search input cannot alter the query. */
function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Exchange a Better Auth session token for our JWT (plan 7.3).
 * The session token arrives as `Authorization: Bearer <sessionToken>` and is
 * verified by Better Auth itself - we only re-read the account afterwards.
 */
export async function exchangeSession(headers) {
  const auth = getAuth();
  if (!auth) {
    throw new ApiError(503, "Auth service is not ready yet (database connecting)");
  }

  let session = null;
  try {
    session = await auth.api.getSession({ headers: fromNodeHeaders(headers) });
  } catch {
    throw new ApiError(401, "Session expired or invalid");
  }
  if (!session?.user?.email) {
    throw new ApiError(401, "Session expired or invalid");
  }

  const doc = await User.findOne({ email: session.user.email.toLowerCase() }).lean();
  if (!doc) {
    throw new ApiError(401, "Account not found");
  }

  return { token: signToken(doc.email), user: publicUser(doc) };
}

/** Current user's profile (any authenticated role). */
export async function getProfile(email) {
  const doc = await User.findOne({ email }).lean();
  if (!doc) throw new ApiError(404, "Account not found");
  return publicUser(doc);
}

/**
 * Whitelisted profile update - only the fields a user may edit about
 * themselves. Anything else in the payload is ignored (never partially
 * trusted), and an empty result is a 400 so typos are visible.
 */
export async function updateProfile(email, body) {
  const updates = {};

  const name = optionalString(body, "name", { min: 2, max: 100 });
  if (name !== undefined) updates.name = name;

  const image = optionalString(body, "image", { max: 90_000 });
  if (image !== undefined) {
    const isUrl = /^https?:\/\//.test(image) || image.startsWith("data:image/");
    if (!isUrl) throw new ApiError(400, "Image must be an http(s) URL or an embedded image");
    updates.image = image;
  }

  const phone = optionalString(body, "phone", { max: 20 });
  if (phone !== undefined) updates.phone = phone;

  const district = optionalString(body, "district", { max: 40 });
  if (district !== undefined) {
    if (!isDistrict(district)) {
      throw new ApiError(400, "District must be one of the 64 districts of Bangladesh");
    }
    updates.district = district;
  }

  const address = optionalString(body, "address", { max: 300 });
  if (address !== undefined) updates.address = address;

  const farmName = optionalString(body, "farmName", { max: 100 });
  if (farmName !== undefined) updates.farmName = farmName;

  if (Object.keys(updates).length === 0) {
    throw new ApiError(400, "No valid fields to update");
  }

  const doc = await User.findOneAndUpdate({ email }, { $set: updates }, { new: true }).lean();
  if (!doc) throw new ApiError(404, "Account not found");
  return publicUser(doc);
}

/** Admin: list accounts with optional role filter and name/email search. */
export async function listUsers({ role, search }) {
  const filter = {};
  if (role) {
    if (!["user", "operator", "admin"].includes(role)) {
      throw new ApiError(400, "Role must be one of: user, operator, admin");
    }
    filter.role = role;
  }
  if (search && String(search).trim()) {
    const rx = { $regex: escapeRegex(String(search).trim()), $options: "i" };
    filter.$or = [{ name: rx }, { email: rx }];
  }

  const docs = await User.find(filter).sort({ createdAt: -1 }).limit(500).lean();
  return docs.map(publicUser);
}

/** Admin: verify / unverify an operator account (batch-management gate). */
export async function verifyAccount(id, isVerified) {
  requireId(id, "userId");
  requireBoolean(isVerified, "isVerified");

  const doc = await User.findById(id).lean();
  if (!doc) throw new ApiError(404, "User not found");
  if (doc.role !== "operator") {
    throw new ApiError(400, "Only operator accounts can be verified or unverified");
  }

  const updated = await User.findByIdAndUpdate(id, { $set: { isVerified } }, { new: true }).lean();
  return publicUser(updated);
}
