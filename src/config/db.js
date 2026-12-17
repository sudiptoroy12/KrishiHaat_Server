/**
 * MongoDB connection.
 * - Connects without blocking HTTP startup.
 * - Development: retries every 10s if the database is unreachable.
 * - Production: exits with a clear error (a data API without a database is useless).
 */
const mongoose = require("mongoose");
const env = require("./env");

const RETRY_DELAY_MS = 10_000;
let retryTimer = null;

mongoose.connection.on("connected", () => {
  console.log("✓ MongoDB connected");
});
mongoose.connection.on("disconnected", () => {
  console.warn("⚠ MongoDB disconnected");
});

async function connectDB() {
  try {
    await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  } catch (error) {
    console.error(`✖ MongoDB connection failed: ${error.message}`);
    if (env.isProduction) {
      console.error("Exiting: MongoDB is required in production.");
      process.exit(1);
    }
    console.error(`  Retrying in ${RETRY_DELAY_MS / 1000}s...`);
    retryTimer = setTimeout(connectDB, RETRY_DELAY_MS);
  }
}

async function disconnectDB() {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  await mongoose.connection.close();
}

/** `true` when the default connection is open — used by the health endpoint. */
function isDbConnected() {
  return mongoose.connection.readyState === 1;
}

module.exports = { connectDB, disconnectDB, isDbConnected };
