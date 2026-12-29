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
import env from "../../config/env.js";
import { getAuth, } from "../../config/betterauth.js";
import { fromNodeHeaders } from "better-auth/node";
import { optionalString, requireBoolean, requireEnum, requireId } from "../../utils/validate.js";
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

/* ------------------------------------------------------------------ */
/* One-click demo login                                               */
/* ------------------------------------------------------------------ */

export const DEMO_LOGIN_ROLES = ["admin", "operator", "buyer"];

/**
 * Server-side role -> env mapping. `expectedRole` is the MongoDB role the
 * account MUST already have - demo login never creates an account, never
 * promotes a buyer to operator/admin and never flips isVerified.
 * Buyer maps to Mongo role "user" (the buyer role in this app).
 */
const DEMO_ACCOUNT_SPECS = {
  admin: {
    label: "admin",
    emailEnv: "DEMO_ADMIN_EMAIL",
    passwordEnv: "DEMO_ADMIN_PASSWORD",
    expectedRole: "admin",
  },
  operator: {
    label: "operator",
    emailEnv: "DEMO_OPERATOR_EMAIL",
    passwordEnv: "DEMO_OPERATOR_PASSWORD",
    expectedRole: "operator",
  },
  buyer: {
    label: "buyer",
    emailEnv: "DEMO_BUYER_EMAIL",
    passwordEnv: "DEMO_BUYER_PASSWORD",
    expectedRole: "user",
  },
};

/**
 * Demo one-click sign-in (POST /api/auth/demo-login).
 *
 * Security guarantees:
 *  - Accepts ONLY { role: "admin" | "operator" | "buyer" }. Any caller-supplied
 *    email or password is rejected outright - credentials come exclusively
 *    from server environment variables (env.DEMO_*), never from req.body.
 *  - Account must already exist in MongoDB with the matching DB role.
 *  - Password is verified by Better Auth itself (auth.api.signInEmail ->
 *    scrypt/hash verify + real `sessions` document), never bypassed.
 *  - That real Better Auth session is then exchanged through exchangeSession
 *    for our HS256 JWT, so the result is identical to a normal email login
 *    (including localStorage shape, boot refresh and sign-out revocation).
 */
export async function loginDemoAccount(body = {}) {
  if (body.email !== undefined || body.password !== undefined) {
    throw new ApiError(400, "Demo login does not accept an email or password in the request");
  }
  const roleKey = requireEnum(body.role, DEMO_LOGIN_ROLES, "role");

  if (!env.DEMO_LOGIN_ENABLED) {
    throw new ApiError(503, "Demo login is disabled on this server");
  }

  const spec = DEMO_ACCOUNT_SPECS[roleKey];
  const email = String(env[spec.emailEnv] || "").trim().toLowerCase();
  const password = env[spec.passwordEnv] || env.DEMO_LOGIN_PASSWORD || "";
  if (!email || !password) {
    throw new ApiError(
      503,
      "Demo login is not configured on this server yet. Please sign in with your email and password."
    );
  }

  const account = await User.findOne({ email }).lean();
  if (!account) {
    throw new ApiError(404, `The demo ${spec.label} account is not available on this server`);
  }
  if (account.role !== spec.expectedRole) {
    throw new ApiError(403, `Demo ${spec.label} sign-in refused: account role does not match`);
  }

  const auth = getAuth();
  if (!auth) {
    throw new ApiError(503, "Auth service is not ready yet (database connecting)");
  }

  let sessionToken = "";
  try {
    const signed = await auth.api.signInEmail({
      body: { email: account.email, password },
    });
    sessionToken = signed?.token || "";
  } catch (err) {
    // Never forward Better Auth internals or stack traces here; map auth
    // failures to a clean, honest status. Password value is never logged.
    const status = Number(err?.statusCode) || 0;
    if (status === 401 || status === 400 || status === 403) {
      throw new ApiError(
        401,
        "Demo sign-in failed. Please sign in manually with email and password."
      );
    }
    throw new ApiError(503, "Demo sign-in is temporarily unavailable. Please try again.");
  }

  if (!sessionToken) {
    throw new ApiError(503, "Demo sign-in failed. Please try again.");
  }

  const exchanged = await exchangeSession({
    authorization: `Bearer ${sessionToken}`,
  });

  return {
    token: exchanged.token, // our HS256 JWT for Authorization: Bearer
    sessionToken, // Better Auth session token (boot refresh + logout revoke)
    user: exchanged.user,
  };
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
