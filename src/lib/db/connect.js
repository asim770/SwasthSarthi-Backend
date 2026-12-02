import mongoose from "mongoose";
import { env } from "@/lib/env";
let cached = global.mongooseCache || { conn: null, promise: null };
if (!global.mongooseCache) {
    global.mongooseCache = cached;
}
export async function connectToDatabase() {
    if (cached.conn) {
        return cached.conn;
    }
    if (!cached.promise) {
        const opts = {
            bufferCommands: false,
            serverSelectionTimeoutMS: 5000,
        };
        cached.promise = mongoose
            .connect(env.MONGODB_URI, opts)
            .then((m) => {
            console.log("✅ MongoDB connected successfully to SwasthSaarthi database");
            return m;
        })
            .catch((err) => {
            console.error("❌ MongoDB connection error:", err.message);
            cached.promise = null;
            throw err;
        });
    }
    try {
        cached.conn = await cached.promise;
    }
    catch (err) {
        cached.promise = null;
        throw err;
    }
    return cached.conn;
}
export function getDatabaseStatus() {
    const readyStates = {
        0: "disconnected",
        1: "connected",
        2: "connecting",
        3: "disconnecting",
    };
    const state = mongoose.connection.readyState;
    return {
        status: readyStates[state] ?? "disconnected",
        readyState: state,
        databaseName: mongoose.connection.name || undefined,
    };
}
