/**
 * Server entry point (ES Modules) — starts HTTP, then connects to MongoDB.
 * DB failure never blocks the health endpoint in development (it retries);
 * in production a missing database is a fatal error.
 */
import app from "./app.js";
import env from "./config/env.js";
import { connectDB, disconnectDB } from "./config/db.js";

const server = app.listen(env.PORT, () => {
  console.log(`\n🌱 KrishiHaat API running in ${env.NODE_ENV} mode`);
  console.log(`   http://localhost:${env.PORT}`);
  console.log(`   health: http://localhost:${env.PORT}/api/health\n`);
  // Connect after the listener is up so the API answers even while the DB retries.
  connectDB();
});

// Graceful shutdown (nodemon restarts, deploys, Ctrl+C).
async function shutdown(signal) {
  console.log(`\n${signal} received — shutting down...`);
  server.close(async () => {
    await disconnectDB();
    process.exit(0);
  });
  // Force exit if something hangs.
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

// Last-resort guard: never let an unhandled rejection kill the server silently.
process.on("unhandledRejection", (reason) => {
  console.error("✖ Unhandled promise rejection:", reason);
});
