import mongoose, { Schema } from "mongoose";
const AuthChallengeSchema = new Schema({
    challengeId: {
        type: String,
        required: true,
        unique: true,
        index: true,
    },
    identifier: {
        type: String,
        required: true,
        lowercase: true,
        trim: true,
        index: true,
    },
    channel: {
        type: String,
        enum: ["sms", "email", "mock"],
        default: "mock",
        required: true,
        index: true,
    },
    destination: {
        type: String,
        default: function () {
            return this.identifier;
        },
        trim: true,
    },
    maskedDestination: {
        type: String,
        default: function () {
            return this.identifier;
        },
        trim: true,
    },
    purpose: {
        type: String,
        default: "LOGIN_VERIFICATION",
        required: true,
        index: true,
    },
    transactionId: {
        type: String,
        index: true,
    },
    resendCooldownUntil: {
        type: Date,
    },
    userId: {
        type: Schema.Types.ObjectId,
        ref: "User",
    },
    otpHash: {
        type: String,
        required: true,
    },
    devOtp: {
        type: String,
    },
    attempts: {
        type: Number,
        default: 0,
    },
    maxAttempts: {
        type: Number,
        default: 3,
    },
    status: {
        type: String,
        enum: ["PENDING", "VERIFIED", "CONSUMED", "EXPIRED", "EXHAUSTED"],
        default: "PENDING",
        index: true,
    },
    expiresAt: {
        type: Date,
        required: true,
        index: true,
    },
    verifiedAt: {
        type: Date,
    },
    resetTokenHash: {
        type: String,
        index: true,
    },
    resetTokenExpiresAt: {
        type: Date,
    },
    resendCount: {
        type: Number,
        default: 0,
    },
    lastResentAt: {
        type: Date,
    },
    consumedAt: {
        type: Date,
    },
    ipAddress: {
        type: String,
    },
    createdAt: {
        type: Date,
        default: Date.now,
        expires: 600, // MongoDB TTL index: 10 minutes
    },
}, {
    timestamps: false,
});
export const AuthChallenge = mongoose.models.AuthChallenge ||
    mongoose.model("AuthChallenge", AuthChallengeSchema);
