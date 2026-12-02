import mongoose, { Schema } from "mongoose";
const FacilityStatusHistorySchema = new Schema({
    fromStatus: {
        type: String,
        enum: ["PENDING", "APPROVED", "REJECTED", "SUSPENDED"],
        required: true,
    },
    toStatus: {
        type: String,
        enum: ["PENDING", "APPROVED", "REJECTED", "SUSPENDED"],
        required: true,
    },
    changedBy: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true,
    },
    changedByName: {
        type: String,
        required: true,
    },
    changedAt: {
        type: Date,
        default: Date.now,
    },
    reason: {
        type: String,
    },
}, { _id: false });
const FacilitySchema = new Schema({
    facilityId: {
        type: String,
        required: true,
        unique: true,
        uppercase: true,
        trim: true,
        index: true,
    },
    name: {
        type: String,
        required: true,
        trim: true,
        index: true,
    },
    type: {
        type: String,
        required: true,
        enum: ["HOSPITAL", "LABORATORY", "PHARMACY", "CLINIC"],
        index: true,
    },
    status: {
        type: String,
        required: true,
        enum: ["PENDING", "APPROVED", "REJECTED", "SUSPENDED"],
        default: "PENDING",
        index: true,
    },
    address: {
        type: String,
        trim: true,
    },
    city: {
        type: String,
        trim: true,
    },
    state: {
        type: String,
        trim: true,
    },
    contactPhone: {
        type: String,
        trim: true,
    },
    contactEmail: {
        type: String,
        trim: true,
        lowercase: true,
    },
    demoHfrId: {
        type: String,
        trim: true,
        index: true,
    },
    registeredBy: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true,
        index: true,
    },
    registeredByName: {
        type: String,
        required: true,
    },
    verifiedBy: {
        type: Schema.Types.ObjectId,
        ref: "User",
    },
    verifiedByName: {
        type: String,
    },
    verifiedAt: {
        type: Date,
    },
    statusReason: {
        type: String,
    },
    changeHistory: {
        type: [FacilityStatusHistorySchema],
        default: [],
    },
}, {
    timestamps: true,
});
FacilitySchema.index({ status: 1, type: 1 });
FacilitySchema.index({ name: 1, status: 1 });
export const Facility = mongoose.models.Facility || mongoose.model("Facility", FacilitySchema);
