/**
 * User Mongoose model — collection: `users` (one of the 5 application collections).
 *
 * IMPORTANT: Better Auth's MongoDB adapter owns the writes to this collection
 * (registration, login). We configure it so its user collection IS `users`
 * and add the extra fields through Better Auth `additionalFields`
 * (role, phone, district, address, farmName, isVerified).
 * This model is our read/validated-write view of the same collection —
 * never a second user store.
 * (Schema defined when the auth phase is implemented.)
 */
module.exports = {};
