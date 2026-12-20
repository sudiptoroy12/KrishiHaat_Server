/**
 * User model - collection: `users` (one of the 5 application collections;
 * shared with Better Auth, which is the ONLY writer of `password` data).
 *
 * Used by our services for role/verification checks, profile updates and the
 * admin user list. Better Auth writes the same collection through the native
 * driver, so the schema is permissive (`strict: false` keeps its extra fields
 * intact) and timestamps are owned by Better Auth.
 */
import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    name: { type: String, default: "" },
    email: { type: String, required: true, trim: true, lowercase: true },
    image: { type: String, default: "" },
    emailVerified: { type: Boolean, default: false },

    // Application role - admin can ONLY be granted by another admin.
    role: { type: String, enum: ["user", "operator", "admin"], default: "user" },

    phone: { type: String, default: "" },
    district: { type: String, default: "" },
    address: { type: String, default: "" },
    farmName: { type: String, default: "" },

    // Operator gate - set only via PATCH /api/admin/users/:id/verify.
    isVerified: { type: Boolean, default: false },
  },
  {
    collection: "users",
    strict: false, // preserve Better Auth's own fields (sessions, providerData...)
    timestamps: false, // Better Auth maintains createdAt/updatedAt
  }
);

// NOTE: no email index here - Better Auth owns `users_email_uidx` on this
// collection; a second index with different options would conflict.

export default mongoose.models.User || mongoose.model("User", userSchema);
