import mongoose, { Schema } from "mongoose";
const SessionSchema = new Schema({
    sessionId: {
        type: String,
        required: true,
        unique: true,
        index: true,
    },
    tokenHash: {
        type: String,
        required: true,
        unique: true,
        index: true,
    },
    userId: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true,
        index: true,
    },
    role: {
        type: String,
        required: true,
        enum: ["patient", "doctor", "laboratory", "pharmacy", "admin"],
        index: true,
    },
    csrfSecret: {
        type: String,
        required: true,
    },
    ipAddress: {
        type: String,
    },
    userAgent: {
        type: String,
    },
    lastActivityAt: {
        type: Date,
        default: Date.now,
        index: true,
    },
    expiresAt: {
        type: Date,
        required: true,
        index: true,
    },
    isRevoked: {
        type: Boolean,
        default: false,
        index: true,
    },
    revokedAt: {
        type: Date,
    },
}, {
    timestamps: true,
});
export const Session = mongoose.models.Session || mongoose.model("Session", SessionSchema);
