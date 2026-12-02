import mongoose from "mongoose";
import { User } from "@/lib/db/models/User";
import { ForbiddenError, NotFoundError, } from "./errors";
import { assertSafeQueryInput, assertSafeIdentifier } from "./sanitizer";
import { logAuditEvent } from "./audit";
import { connectToDatabase } from "@/lib/db/connect";
/**
 * Resolve a patient document by MongoDB _id, unique patientId, abhaAddress, or abhaId
 */
export async function resolvePatientUser(identifier) {
    assertSafeIdentifier(identifier, "patientIdentifier");
    await connectToDatabase();
    let patient = null;
    if (mongoose.isValidObjectId(identifier)) {
        patient = await User.findById(identifier);
    }
    if (!patient) {
        patient = await User.findOne({
            $or: [
                { patientId: identifier },
                { patientId: identifier.toUpperCase() },
                { abhaAddress: identifier.toLowerCase() },
                { abhaId: identifier },
                { email: identifier.toLowerCase() },
            ],
        });
    }
    if (!patient || patient.role !== "patient") {
        throw new NotFoundError(`Patient record not found for identifier '${identifier}'.`);
    }
    return patient;
}
/**
 * Retrieve patient demographic profile enforcing ownership and authorized discovery
 */
export async function getPatientProfile(principal, targetPatientId) {
    assertSafeIdentifier(targetPatientId, "targetPatientId");
    await connectToDatabase();
    const patient = await resolvePatientUser(targetPatientId);
    // 1. Patient role: strict ownership assertion
    if (principal.role === "patient") {
        const isOwner = principal.id === patient._id.toString() ||
            (principal.patientId && principal.patientId === patient.patientId);
        if (!isOwner) {
            await logAuditEvent({
                action: "READ_PATIENT_PROFILE_DENIED",
                principal,
                targetResourceType: "Patient",
                targetResourceId: targetPatientId,
                outcome: "DENIED",
                denialReason: "IDOR Attempt: Patient tried to access another patient's profile",
            });
            throw new ForbiddenError("Access denied. You are only permitted to access your own patient profile.");
        }
    }
    await logAuditEvent({
        action: "READ_PATIENT_PROFILE",
        principal,
        targetResourceType: "Patient",
        targetResourceId: targetPatientId,
        targetPatientId: patient._id,
        outcome: "ALLOWED",
    });
    // Minimum necessary representation based on role
    if (principal.role === "admin") {
        return {
            _id: patient._id,
            patientId: patient.patientId,
            abhaId: patient.abhaId,
            abhaAddress: patient.abhaAddress,
            name: patient.name,
            role: patient.role,
            isActive: patient.isActive,
            createdAt: patient.createdAt,
        };
    }
    if (principal.role === "laboratory" || principal.role === "pharmacy") {
        // Minimum necessary for specimen/dispensation intake
        return {
            _id: patient._id,
            patientId: patient.patientId,
            abhaId: patient.abhaId,
            abhaAddress: patient.abhaAddress,
            name: patient.name,
            gender: patient.gender,
            dateOfBirth: patient.dateOfBirth,
        };
    }
    // Patient self or treating Doctor
    return {
        _id: patient._id,
        patientId: patient.patientId,
        abhaId: patient.abhaId,
        abhaAddress: patient.abhaAddress,
        name: patient.name,
        role: patient.role,
        isActive: patient.isActive,
        phone: patient.phone,
        email: patient.email,
        gender: patient.gender,
        dateOfBirth: patient.dateOfBirth,
        createdAt: patient.createdAt,
        updatedAt: patient.updatedAt,
    };
}
/**
 * List discoverable patients for authorized healthcare providers (Doctor)
 */
export async function listDiscoverablePatients(principal, queryFilter) {
    await connectToDatabase();
    if (principal.role !== "doctor") {
        throw new ForbiddenError("Only registered healthcare practitioners may search patient registries.");
    }
    const query = {
        role: "patient",
        isActive: true,
        name: { $ne: "Rahul Verma" },
        patientId: { $ne: "PID-10000001" },
        email: { $not: /@synthetic\.demo$/i },
        abhaAddress: { $ne: "rahul.verma@sbx" },
    };
    if (queryFilter && queryFilter.trim()) {
        const q = queryFilter.trim();
        assertSafeQueryInput(q);
        const escapedQ = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        query.$or = [
            { patientId: { $regex: escapedQ, $options: "i" } },
            { name: { $regex: escapedQ, $options: "i" } },
            { abhaAddress: { $regex: escapedQ, $options: "i" } },
            { abhaId: { $regex: escapedQ, $options: "i" } },
            { email: { $regex: escapedQ, $options: "i" } },
            { phone: { $regex: escapedQ, $options: "i" } },
        ];
    }
    const patients = await User.find(query)
        .select("_id patientId name abhaId abhaAddress gender dateOfBirth phone email")
        .limit(20);
    return patients.map((p) => ({
        id: p._id.toString(),
        _id: p._id,
        patientId: p.patientId,
        name: p.name,
        email: p.email,
        abhaId: p.abhaId,
        abhaAddress: p.abhaAddress,
        gender: p.gender,
        dateOfBirth: p.dateOfBirth,
        phone: p.phone,
    }));
}
/**
 * Update patient profile with protection against mass assignment
 */
export async function updatePatientProfile(principal, targetPatientId, input) {
    assertSafeIdentifier(targetPatientId, "targetPatientId");
    assertSafeQueryInput(input);
    await connectToDatabase();
    const patient = await resolvePatientUser(targetPatientId);
    // Strict ownership: only the patient themselves can update their profile
    const isOwner = principal.role === "patient" &&
        (principal.id === patient._id.toString() ||
            (principal.patientId && principal.patientId === patient.patientId));
    if (!isOwner) {
        await logAuditEvent({
            action: "UPDATE_PATIENT_PROFILE_DENIED",
            principal,
            targetResourceType: "Patient",
            targetResourceId: targetPatientId,
            outcome: "DENIED",
            denialReason: "User is not authorized to edit this patient profile",
        });
        throw new ForbiddenError("You may only update your own profile.");
    }
    // Construct validated update object explicitly (mass assignment prevention)
    const allowedUpdates = {};
    if (input.phone !== undefined)
        allowedUpdates.phone = input.phone.trim();
    if (input.email !== undefined)
        allowedUpdates.email = input.email.trim().toLowerCase();
    if (input.gender !== undefined)
        allowedUpdates.gender = input.gender;
    if (input.dateOfBirth !== undefined)
        allowedUpdates.dateOfBirth = input.dateOfBirth;
    const updatedPatient = await User.findByIdAndUpdate(patient._id, { $set: allowedUpdates }, { returnDocument: "after" }).select("_id patientId abhaId abhaAddress name role isActive phone email gender dateOfBirth");
    if (!updatedPatient) {
        throw new NotFoundError("Patient not found.");
    }
    await logAuditEvent({
        action: "UPDATE_PATIENT_PROFILE",
        principal,
        targetResourceType: "Patient",
        targetResourceId: targetPatientId,
        targetPatientId: updatedPatient._id,
        outcome: "ALLOWED",
    });
    return updatedPatient;
}
