import mongoose, { Schema } from "mongoose";
const NotificationSchema = new Schema({
    notificationId: {
        type: String,
        required: true,
        unique: true,
        index: true,
        default: () => `NOTIF-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    },
    recipientId: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true,
        index: true,
    },
    recipientAbha: {
        type: String,
        required: false,
        lowercase: true,
        trim: true,
        default: "",
        index: true,
    },
    recipientRole: {
        type: String,
        index: true,
    },
    category: {
        type: String,
        required: true,
        enum: [
            "CONSENT",
            "RECORD_ACCESS",
            "LAB_REPORT",
            "PRESCRIPTION",
            "ONBOARDING",
            "SECURITY",
            "CONSULTATION",
            "DISPENSE",
        ],
        index: true,
    },
    title: {
        type: String,
        required: true,
        trim: true,
    },
    message: {
        type: String,
        required: true,
        trim: true,
    },
    relatedResourceId: {
        type: String,
        trim: true,
        index: true,
    },
    relatedResourceType: {
        type: String,
        trim: true,
        index: true,
    },
    isRead: {
        type: Boolean,
        default: false,
        index: true,
    },
    readAt: {
        type: Date,
    },
    deliveryStatus: {
        type: String,
        enum: ["PENDING", "DELIVERED", "FAILED"],
        default: "DELIVERED",
        index: true,
    },
    idempotencyKey: {
        type: String,
        required: true,
        unique: true,
        index: true,
    },
    retryCount: {
        type: Number,
        default: 0,
    },
    metadata: {
        type: Schema.Types.Mixed,
        default: {},
    },
}, {
    timestamps: true,
});
NotificationSchema.index({ recipientId: 1, isRead: 1, createdAt: -1 });
NotificationSchema.index({ recipientAbha: 1, createdAt: -1 });
export const Notification = mongoose.models.Notification ||
    mongoose.model("Notification", NotificationSchema);
