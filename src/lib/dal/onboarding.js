import mongoose from "mongoose";
import { Facility } from "@/lib/db/models/Facility";
import { User } from "@/lib/db/models/User";
import { ForbiddenError, NotFoundError, ValidationError, ConflictError, } from "./errors";
import { requireAllowedRole } from "./policies";
import { assertSafeIdentifier } from "./sanitizer";
import { logAuditEvent } from "./audit";
import { connectToDatabase } from "@/lib/db/connect";
/**
 * Mock Registry Verification Service (Demonstration only)
 * Explicitly marks simulated verification from real HPR/HFR registry checks.
 */
export function mockRegistryVerificationCheck(identifier, type) {
    const isSyntheticFormat = type === "HFR"
        ? identifier.startsWith("IN") || identifier.startsWith("FAC")
        : identifier.startsWith("HPR") || identifier.includes("@hpr");
    return {
        verified: Boolean(identifier && identifier.length >= 4),
        registrySource: type === "HFR" ? "MOCK_NATIONAL_HEALTH_FACILITY_REGISTRY" : "MOCK_HEALTHCARE_PROFESSIONALS_REGISTRY",
        complianceNotes: [
            `Format schema validation: ${isSyntheticFormat ? "SYNTHETIC_CONFORMANT" : "STANDARD_COMPLIANT"}`,
            "State Medical Council accreditation simulated: VALID",
            "ABDM Sandboxed HFR/HPR Identifier active: YES",
        ],
        disclaimer: "SIMULATED_DEMO_REGISTRY: This verification was produced by the SwasthSaarthi mock sandbox and does not represent an actual call to the live National Health Authority (NHA) production registries.",
    };
}
/**
 * Register a synthetic healthcare institution
 */
export async function registerInstitution(principal, input) {
    // Admins or facility/clinical representatives can register; patients are blocked
    requireAllowedRole(principal, ["admin", "doctor", "laboratory"], "Patients are not authorized to register healthcare facilities.");
    await connectToDatabase();
    if (!input.name || !input.facilityId || !input.type) {
        throw new ValidationError("Facility name, type, and identifier are required.");
    }
    const existing = await Facility.findOne({
        facilityId: input.facilityId.toUpperCase().trim(),
    });
    if (existing) {
        throw new ConflictError(`Facility with ID '${input.facilityId}' already exists.`);
    }
    const registeredByObjId = new mongoose.Types.ObjectId(principal.id);
    const facility = await Facility.create({
        facilityId: input.facilityId.toUpperCase().trim(),
        name: input.name.trim(),
        type: input.type,
        status: "PENDING",
        address: input.address?.trim(),
        city: input.city?.trim(),
        state: input.state?.trim(),
        contactPhone: input.contactPhone?.trim(),
        contactEmail: input.contactEmail?.trim(),
        demoHfrId: input.demoHfrId || `IN07${Date.now().toString().slice(-6)}`,
        registeredBy: registeredByObjId,
        registeredByName: principal.name,
        changeHistory: [
            {
                fromStatus: "PENDING",
                toStatus: "PENDING",
                changedBy: registeredByObjId,
                changedByName: principal.name,
                changedAt: new Date(),
                reason: "Initial synthetic facility registration submitted for admin review.",
            },
        ],
    });
    await logAuditEvent({
        action: "INSTITUTION_REGISTERED",
        principal,
        targetResourceType: "Facility",
        targetResourceId: facility.facilityId,
        outcome: "ALLOWED",
        metadata: {
            name: facility.name,
            type: facility.type,
            facilityId: facility.facilityId,
        },
    });
    return facility;
}
/**
 * List institutions within administrative scope
 */
export async function listInstitutions(principal, statusFilter) {
    requireAllowedRole(principal, ["admin"], "Only administrators may list institutional registries.");
    await connectToDatabase();
    const query = {};
    if (statusFilter && statusFilter !== "ALL") {
        query.status = statusFilter;
    }
    return Facility.find(query).sort({ createdAt: -1 });
}
/**
 * Review institution verification decision (Approve, Reject, Suspend)
 * Self-approval strictly forbidden
 */
export async function reviewInstitution(principal, facilityId, input) {
    requireAllowedRole(principal, ["admin"], "Only administrators may approve, reject, or suspend institutions.");
    assertSafeIdentifier(facilityId, "facilityId");
    await connectToDatabase();
    const facility = await Facility.findOne({ facilityId: facilityId.toUpperCase().trim() });
    if (!facility) {
        throw new NotFoundError(`Facility with identifier '${facilityId}' not found.`);
    }
    // Prevent self-approval if an administrator registered the institution
    if (facility.registeredBy.toString() === principal.id) {
        await logAuditEvent({
            action: "INSTITUTION_SELF_APPROVAL_BLOCKED",
            principal,
            targetResourceType: "Facility",
            targetResourceId: facilityId,
            outcome: "DENIED",
            denialReason: "User attempted to review/approve an institution they registered.",
        });
        throw new ForbiddenError("Self-approval forbidden. An institution cannot be approved by its registrant.");
    }
    const previousStatus = facility.status;
    const newStatus = input.decision;
    const finalReason = (input.reason && input.reason.trim()) || "Reviewed and processed by administrator.";
    // Validate state transitions
    if (previousStatus === newStatus) {
        throw new ValidationError(`Facility is already in state '${newStatus}'.`);
    }
    facility.status = newStatus;
    facility.verifiedBy = new mongoose.Types.ObjectId(principal.id);
    facility.verifiedByName = principal.name;
    facility.verifiedAt = new Date();
    facility.statusReason = finalReason;
    facility.changeHistory.push({
        fromStatus: previousStatus,
        toStatus: newStatus,
        changedBy: new mongoose.Types.ObjectId(principal.id),
        changedByName: principal.name,
        changedAt: new Date(),
        reason: finalReason,
    });
    await facility.save();
    // Synchronize the self-registered laboratory account linked to this facility
    if (facility.registeredBy) {
        const regUser = await User.findById(facility.registeredBy);
        if (regUser &&
            regUser.role === "laboratory" &&
            regUser.verificationStatus !== newStatus) {
            const userPrevStatus = regUser.verificationStatus || "PENDING";
            regUser.verificationStatus = newStatus;
            regUser.accountStatus = newStatus === "APPROVED" ? "active" : "suspended";
            regUser.isActive = newStatus === "APPROVED";
            regUser.verifiedBy = new mongoose.Types.ObjectId(principal.id);
            regUser.verifiedByName = principal.name;
            regUser.verifiedAt = new Date();
            regUser.statusReason = finalReason;
            regUser.verificationHistory.push({
                fromStatus: userPrevStatus,
                toStatus: newStatus,
                changedBy: new mongoose.Types.ObjectId(principal.id),
                changedByName: principal.name,
                changedAt: new Date(),
                reason: finalReason,
            });
            await regUser.save();
            try {
                const { sendHealthcareEventNotification } = await import("@/lib/services/notificationService");
                await sendHealthcareEventNotification({
                    type: "PRACTITIONER_REVIEWED",
                    targetUserId: regUser._id,
                    status: newStatus,
                    metadata: { reason: finalReason },
                });
            }
            catch (notifErr) {
                console.warn("Institution user notification notice:", notifErr);
            }
        }
    }
    await logAuditEvent({
        action: `INSTITUTION_${newStatus}`,
        principal,
        targetResourceType: "Facility",
        targetResourceId: facilityId,
        outcome: "ALLOWED",
        metadata: {
            fromStatus: previousStatus,
            toStatus: newStatus,
            reason: finalReason,
        },
    });
    return facility;
}
/**
 * List practitioner verification requests
 */
export async function listPractitionerVerifications(principal, statusFilter) {
    requireAllowedRole(principal, ["admin"], "Only administrators may inspect practitioner verification queues.");
    await connectToDatabase();
    const query = {
        role: { $in: ["doctor", "laboratory"] },
    };
    if (statusFilter && statusFilter !== "ALL") {
        query.verificationStatus = statusFilter;
    }
    return User.find(query)
        .select("_id name abhaId abhaAddress role facility specialization verificationStatus hprId hfrId createdAt updatedAt")
        .sort({ createdAt: -1 });
}
/**
 * Review practitioner verification (Approve, Reject, Suspend)
 * Self-approval strictly forbidden
 */
export async function reviewPractitioner(principal, targetUserId, input) {
    if (principal.id === targetUserId) {
        await logAuditEvent({
            action: "PRACTITIONER_SELF_APPROVAL_BLOCKED",
            principal,
            targetResourceType: "User",
            targetResourceId: targetUserId,
            outcome: "DENIED",
            denialReason: "User attempted to verify their own professional credentials.",
        });
        throw new ForbiddenError("Self-approval forbidden. You cannot verify your own professional account.");
    }
    requireAllowedRole(principal, ["admin"], "Only administrators may verify practitioners.");
    const user = await User.findById(targetUserId);
    if (!user || user.role === "patient" || user.role === "admin") {
        throw new NotFoundError(`Practitioner account '${targetUserId}' not found.`);
    }
    const previousStatus = user.verificationStatus || "PENDING";
    const newStatus = input.decision;
    const finalReason = (input.reason && input.reason.trim()) || "Reviewed and processed by administrator.";
    if (previousStatus === newStatus) {
        throw new ValidationError(`Practitioner is already in status '${newStatus}'.`);
    }
    user.verificationStatus = newStatus;
    user.verifiedBy = new mongoose.Types.ObjectId(principal.id);
    user.verifiedByName = principal.name;
    user.verifiedAt = new Date();
    user.statusReason = finalReason;
    // If practitioner is suspended or rejected, set isActive to false
    if (newStatus === "SUSPENDED" || newStatus === "REJECTED") {
        user.isActive = false;
    }
    else if (newStatus === "APPROVED") {
        user.isActive = true;
    }
    user.verificationHistory.push({
        fromStatus: previousStatus,
        toStatus: newStatus,
        changedBy: new mongoose.Types.ObjectId(principal.id),
        changedByName: principal.name,
        changedAt: new Date(),
        reason: finalReason,
    });
    await user.save();
    // If practitioner is associated with a facility, harmonize the facility verification status
    if (user.facility) {
        if (newStatus === "APPROVED") {
            await Facility.updateMany({
                $or: [
                    { name: user.facility },
                    { facilityId: user.facility },
                    { registeredBy: user._id },
                ],
                status: "PENDING",
            }, {
                $set: {
                    status: "APPROVED",
                    verifiedBy: new mongoose.Types.ObjectId(principal.id),
                    verifiedByName: principal.name,
                    verifiedAt: new Date(),
                    statusReason: `Approved via practitioner ${user.name} review`,
                },
            });
        }
        else if (newStatus === "SUSPENDED" || newStatus === "REJECTED") {
            await Facility.updateMany({
                $or: [
                    { name: user.facility },
                    { facilityId: user.facility },
                    { registeredBy: user._id },
                ],
            }, {
                $set: {
                    status: newStatus,
                    statusReason: `Updated to ${newStatus} via practitioner ${user.name} review`,
                },
            });
        }
    }
    await logAuditEvent({
        action: `PRACTITIONER_${newStatus}`,
        principal,
        targetResourceType: "User",
        targetResourceId: targetUserId,
        outcome: "ALLOWED",
        metadata: {
            practitionerRole: user.role,
            fromStatus: previousStatus,
            toStatus: newStatus,
            reason: finalReason,
        },
    });
    // Notify practitioner of verification decision
    try {
        const { sendHealthcareEventNotification } = await import("@/lib/services/notificationService");
        await sendHealthcareEventNotification({
            type: "PRACTITIONER_REVIEWED",
            targetUserId: user._id,
            status: newStatus,
            metadata: { reason: finalReason },
        });
    }
    catch (notifErr) {
        console.warn("Practitioner review notification notice:", notifErr);
    }
    return {
        _id: user._id,
        name: user.name,
        role: user.role,
        facility: user.facility,
        verificationStatus: user.verificationStatus,
        isActive: user.isActive,
    };
}
/**
 * Validate that an institution is currently approved and active before protected operations
 */
export async function assertFacilityApproved(facilityNameOrId) {
    await connectToDatabase();
    const facility = await Facility.findOne({
        $or: [
            { name: facilityNameOrId },
            { facilityId: facilityNameOrId.toUpperCase() },
            { demoHfrId: facilityNameOrId },
        ],
    });
    // If facility document exists in DB, strictly enforce that its status is APPROVED
    if (facility && facility.status !== "APPROVED") {
        throw new ForbiddenError(`Facility '${facility.name}' is currently ${facility.status}. Restricted clinical workflows are prohibited.`);
    }
}
