/**
 * Shared Better Auth instance (DEVELOPMENT_PLAN.md 7.1).
 *
 * - MongoDB adapter over the SAME mongoose connection, plural collection
 *   names (users / sessions / accounts / verifications - auth infrastructure,
 *   not counted in the 5 application collections, R1).
 * - additionalFields: role, phone, district, address, farmName, isVerified.
 * - databaseHooks force role to user|operator (admin is impossible to
 *   self-grant) and isVerified=false on every sign-up (R3).
 * - bearer plugin: the session token can travel in an Authorization header
 *   cross-domain (client and server run on different origins).
 * - password policy plugin: >=6 chars, >=1 uppercase, >=1 lowercase (server
 *   side of the registration password rules).
 *
 * The instance is created lazily, on the first request after MongoDB is
 * connected, so importing this module never blocks startup.
 */
import mongoose from "mongoose";
import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { bearer } from "better-auth/plugins";
import { APIError, createAuthMiddleware } from "better-auth/api";
import env from "./env.js";

// >=6 chars with at least one uppercase and one lowercase letter.
const PASSWORD_RULE = /^(?=.*[a-z])(?=.*[A-Z]).{6,}$/;
const PASSWORD_MESSAGE =
  "Password must be at least 6 characters and include an uppercase and a lowercase letter";

/**
 * Better Auth plugin: server-side registration rules.
 * Runs before /sign-up/email - validates the password policy and requires a
 * farm name when registering as an operator.
 */
const registrationPolicy = {
  id: "krishihaat-registration-policy",
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === "/sign-up/email",
        handler: createAuthMiddleware(async (ctx) => {
          const { password, role, farmName } = ctx.body ?? {};

          if (typeof password !== "string" || !PASSWORD_RULE.test(password)) {
            throw new APIError("BAD_REQUEST", { message: PASSWORD_MESSAGE });
          }
          if (role === "operator" && (typeof farmName !== "string" || !farmName.trim())) {
            throw new APIError("BAD_REQUEST", {
              message: "Farm name is required when registering as an operator",
            });
          }
        }),
      },
    ],
  },
};

let authInstance = null;

/**
 * Memoized Better Auth instance. Returns null while MongoDB is not
 * connected yet (the /api/auth handler answers 503 in that window).
 */
export function getAuth() {
  if (authInstance) return authInstance;
  if (mongoose.connection.readyState !== 1) return null;

  const db = mongoose.connection.getClient().db();

  authInstance = betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    // Client origins that may call the auth API (browser sign-in/register).
    trustedOrigins: env.ALLOWED_ORIGINS,
    // No client -> no transactions needed (standalone MongoDB friendly).
    database: mongodbAdapter(db, { usePlural: true }),
    emailAndPassword: { enabled: true, minPasswordLength: 6 },
    // Google sign-in runs BESIDE email/password on the same accounts:
    //  - accountLinking lets an existing password account sign in with
    //    Google when the emails match. Without it Better Auth answers
    //    "account not linked" for every local account, because password
    //    sign-ups are stored emailVerified:false while Google signs in
    //    with a verified email (see link-account.mjs gate). Google has
    //    proven ownership of the address either way, so linking is safe.
    //  - requireLocalEmailVerified:false is the switch that makes the
    //    duplicate-email case link instead of erroring (see above).
    //  - updateUserInfoOnLink stays at its default (false): Google's
    //    name/image NEVER overwrite the local profile, and roles are
    //    untouched - linking only adds an `accounts` row.
    account: {
      accountLinking: {
        enabled: true,
        requireLocalEmailVerified: false,
      },
    },
    ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? {
          socialProviders: {
            google: {
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
            },
          },
        }
      : {}),
    advanced: { database: { usePlural: true } },
    // additionalFields must be nested under the model name (options.user.*):
    // top-level additionalFields are silently ignored by the schema layer and
    // every field would be stripped before insert.
    user: {
      additionalFields: {
        role: { type: "string", required: false, defaultValue: "user" },
        phone: { type: "string", required: false },
        district: { type: "string", required: false },
        address: { type: "string", required: false },
        farmName: { type: "string", required: false },
        // Admin-only flag - never accepted from a sign-up payload.
        isVerified: {
          type: "boolean",
          required: false,
          defaultValue: false,
          input: false,
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          // Server-side role hardening: only user|operator can ever be saved.
          before: async (user) => ({
            data: {
              ...user,
              role: user.role === "operator" ? "operator" : "user",
              isVerified: false,
            },
          }),
        },
        update: {
          // Better Auth's /user/update is self-service: it must NEVER change
          // role or isVerified (those change only via our admin endpoints,
          // which use Mongoose directly and do not run this hook).
          before: async (user) => {
            if (user.role !== undefined || user.isVerified !== undefined) {
              throw new APIError("FORBIDDEN", {
                message: "role and isVerified cannot be changed by the user",
              });
            }
          },
        },
      },
    },
    plugins: [bearer(), registrationPolicy],
    telemetry: { enabled: false },
  });

  return authInstance;
}
