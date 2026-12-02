import mongoose, { Schema } from "mongoose";
const HealthRecordSchema = new Schema({
    recordId: {
        type: String,
        required: true,
        unique: true,
        trim: true,
        index: true,
    },
    patientId: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true,
        index: true,
    },
    title: {
        type: String,
        required: true,
        trim: true,
    },
    resourceType: {
        type: String,
        required: true,
        enum: [
            "DiagnosticReport",
            "Encounter",
            "Immunization",
            "Observation",
            "MedicationRequest",
            "MedicationDispense",
            "DocumentReference",
            "ServiceRequest",
            "Patient",
            "Practitioner",
            "Organization",
        ],
        index: true,
    },
    date: {
        type: Date,
        required: true,
        index: true,
    },
    providerFacility: {
        type: String,
        required: true,
        trim: true,
    },
    doctorName: {
        type: String,
        required: true,
        trim: true,
    },
    doctorId: {
        type: Schema.Types.ObjectId,
        ref: "User",
        index: true,
    },
    status: {
        type: String,
        required: true,
        default: "final",
    },
    summary: {
        type: String,
        required: true,
    },
    careContextId: {
        type: String,
        required: true,
        trim: true,
    },
    fhirBundleId: {
        type: String,
        required: true,
        trim: true,
    },
    clinicalData: {
        type: Schema.Types.Mixed,
        default: {},
    },
}, {
    timestamps: true,
});
HealthRecordSchema.index({ patientId: 1, resourceType: 1, date: 1 });
export const HealthRecord = mongoose.models.HealthRecord ||
    mongoose.model("HealthRecord", HealthRecordSchema);
