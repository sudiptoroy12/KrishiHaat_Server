
import mongoose from "mongoose";
import env from "./env.js";

let connectionPromise = null;

mongoose.connection.on("connected", () => {
  console.log("✓ MongoDB connected");
});

mongoose.connection.on("disconnected", () => {
  console.warn("⚠ MongoDB disconnected");
  connectionPromise = null;
});

export async function connectDB() {
  // Reuse an existing connection in a warm Vercel instance.
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  // Prevent multiple simultaneous connection attempts.
  if (connectionPromise) {
    return connectionPromise;
  }

  connectionPromise = mongoose
    .connect(env.MONGODB_URI, {
      serverSelectionTimeoutMS: 10000,
      maxPoolSize: 10,
    })
    .then(() => mongoose.connection)
    .catch((error) => {
      connectionPromise = null;
      console.error(`✖ MongoDB connection failed: ${error.message}`);
      throw error;
    });

  return connectionPromise;
}

export async function disconnectDB() {
  connectionPromise = null;
  await mongoose.connection.close();
}

export function isDbConnected() {
  return mongoose.connection.readyState === 1;
}
