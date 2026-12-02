import mongoose, { Schema } from "mongoose";
export const GENESIS_HASH = "0000000000000000000000000000000000000000000000000000000000000000";
const AuditChainHeadSchema = new Schema({
    chainId: {
        type: String,
        required: true,
        unique: true,
        default: "MAIN",
        index: true,
    },
    currentSequence: {
        type: Number,
        required: true,
        default: 0,
    },
    lastEventHash: {
        type: String,
        required: true,
        default: GENESIS_HASH,
    },
}, {
    timestamps: true,
});
export const AuditChainHead = mongoose.models.AuditChainHead ||
    mongoose.model("AuditChainHead", AuditChainHeadSchema);
