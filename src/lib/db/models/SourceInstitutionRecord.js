import mongoose, { Schema } from "mongoose";
const SourceInstitutionRecordSchema = new Schema({
    recordId: {
        type: String,
        required: true,
        unique: true,
        trim: true,
        index: true,
    },
    institutionId: {
        type: String,
        required: true,
        trim: true,
        index: true,
    },
    institutionName: {
        type: String,
        required: true,
        trim: true,
    },
    institutionType: {
        type: String,
        required: true,
        enum: ["hospital", "clinic", "laboratory", "speciality"],
        default: "hospital",
    },
    patientAbhaId: {
        type: String,
        required: true,
        trim: true,
        index: true,
    },
    patientAbhaAddress: {
        type: String,
        required: true,
        trim: true,
        lowercase: true,
        index: true,
    },
    patientName: {
        type: String,
        required: true,
        trim: true,
    },
    careContextId: {
        type: String,
        required: true,
        trim: true,
        index: true,
    },
    careContextDescription: {
        type: String,
        required: true,
        trim: true,
    },
    resourceType: {
        type: String,
        required: true,
        index: true,
    },
    recordDate: {
        type: Date,
        required: true,
        index: true,
    },
    fhirResource: {
        type: Schema.Types.Mixed,
        required: true,
    },
    status: {
        type: String,
        required: true,
        default: "final",
    },
    isMockData: {
        type: Boolean,
        required: true,
        default: true,
    },
}, {
    timestamps: true,
});
// Indexes for isolation and fast query during authorized exchange
SourceInstitutionRecordSchema.index({ institutionId: 1, patientAbhaAddress: 1 });
SourceInstitutionRecordSchema.index({ patientAbhaAddress: 1, resourceType: 1, recordDate: 1 });
export const SourceInstitutionRecord = mongoose.models.SourceInstitutionRecord ||
    mongoose.model("SourceInstitutionRecord", SourceInstitutionRecordSchema);
