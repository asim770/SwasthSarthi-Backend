import mongoose from "mongoose";
import { LabOrder } from "@/lib/db/models/LabOrder";
import { HealthRecord } from "@/lib/db/models/HealthRecord";
import { SourceInstitutionRecord } from "@/lib/db/models/SourceInstitutionRecord";
import { ConsentArtifact } from "@/lib/db/models/ConsentArtifact";
import { ForbiddenError, NotFoundError, InvalidQueryError, ConsentRequiredError, } from "./errors";
import { requireAllowedRole, assertFacilityMembership, assertDenyAdminClinicalAccess, assertPractitionerApproved, } from "./policies";
import { assertSafeQueryInput, assertSafeIdentifier } from "./sanitizer";
import { logAuditEvent } from "./audit";
import { assertFacilityApproved } from "./onboarding";
import { createNotification } from "./notifications";
import { connectToDatabase } from "@/lib/db/connect";
import { validateFhirResource } from "@/lib/fhir/validator";
/**
 * Doctor creates a synthetic laboratory test order (ServiceRequest)
 */
export async function createLaboratoryOrder(principal, input) {
    requireAllowedRole(principal, ["doctor"], "Only licensed medical practitioners may order laboratory tests.");
    assertPractitionerApproved(principal, "ordering clinical laboratory tests");
    assertSafeQueryInput(input);
    assertSafeIdentifier(input.patientId, "patientId");
    await connectToDatabase();
    const { resolvePatientUser } = await import("./patients");
    const patient = await resolvePatientUser(input.patientId);
    if (!patient.isActive || patient.role !== "patient") {
        throw new NotFoundError("Target patient does not exist or account is inactive.");
    }
    // Doctor must have active consent or authorized clinical access for this patient
    const activeConsent = await ConsentArtifact.findOne({
        patientId: patient._id,
        requesterDoctorId: principal.id,
        status: { $in: ["APPROVED", "GRANTED"] },
        expiresAt: { $gt: new Date() },
    });
    if (!activeConsent) {
        await logAuditEvent({
            action: "CREATE_LAB_ORDER_DENIED",
            principal,
            targetResourceType: "LabOrder",
            targetPatientId: patient._id.toString(),
            outcome: "DENIED",
            denialReason: "No active patient electronic consent found for requesting doctor",
        });
        throw new ConsentRequiredError("Active patient electronic consent is required before ordering clinical tests.");
    }
    const orderId = `LAB-ORD-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const priority = input.priority || "ROUTINE";
    // Construct canonical FHIR R4 ServiceRequest
    const serviceRequestFhir = {
        resourceType: "ServiceRequest",
        id: orderId,
        status: "active",
        intent: "order",
        priority: priority.toLowerCase(),
        code: {
            coding: [
                {
                    system: "http://loinc.org",
                    code: input.testCode.trim(),
                    display: input.testName.trim(),
                },
            ],
            text: input.testName.trim(),
        },
        subject: {
            reference: `Patient/${patient._id.toString()}`,
            display: patient.name,
        },
        requester: {
            reference: `Practitioner/${principal.id}`,
            display: principal.name,
        },
        performer: [
            {
                display: input.targetFacility.trim(),
            },
        ],
        authoredOn: new Date().toISOString(),
        note: input.instructions
            ? [{ text: input.instructions.trim() }]
            : undefined,
    };
    // Validate FHIR R4 ServiceRequest structure
    const validation = validateFhirResource(serviceRequestFhir, {
        expectedPatientId: patient._id.toString(),
        expectedResourceType: "ServiceRequest",
    });
    if (!validation.isValid) {
        const errorMsg = validation.issues.map((i) => i.message).join("; ");
        throw new InvalidQueryError(`ServiceRequest FHIR validation failed: ${errorMsg}`);
    }
    const order = await LabOrder.create({
        orderId,
        patientId: patient._id,
        patientName: patient.name,
        patientAbha: patient.abhaAddress || patient.abhaId,
        doctorId: new mongoose.Types.ObjectId(principal.id),
        doctorName: principal.name,
        targetFacility: input.targetFacility.trim(),
        testName: input.testName.trim(),
        testCode: input.testCode.trim(),
        priority,
        instructions: input.instructions?.trim(),
        status: "ORDERED",
        orderedAt: new Date(),
        fhirResource: serviceRequestFhir,
    });
    await logAuditEvent({
        action: "CREATE_LAB_ORDER",
        principal,
        targetResourceType: "LabOrder",
        targetResourceId: orderId,
        targetPatientId: patient._id.toString(),
        outcome: "ALLOWED",
        metadata: {
            orderId,
            testName: input.testName,
            targetFacility: input.targetFacility,
            priority,
        },
    });
    return order;
}
/**
 * Retrieve laboratory test orders assigned to the authenticated laboratory facility
 */
export async function getLaboratoryOrders(principal, filter) {
    assertDenyAdminClinicalAccess(principal, "laboratory orders");
    requireAllowedRole(principal, ["laboratory"], "Only laboratory technicians may query test orders.");
    assertSafeQueryInput(filter);
    await connectToDatabase();
    if (!principal.facility) {
        throw new ForbiddenError("Laboratory user is not affiliated with a registered facility.");
    }
    const query = {
        targetFacility: principal.facility,
    };
    if (filter?.status && filter.status !== "ALL") {
        query.status = filter.status;
    }
    // Facility-scoped order filtering
    const orders = await LabOrder.find(query).sort({ orderedAt: -1 });
    await logAuditEvent({
        action: "READ_LAB_ORDERS",
        principal,
        targetResourceType: "LabOrder",
        outcome: "ALLOWED",
        metadata: { ordersCount: orders.length, facility: principal.facility },
    });
    return orders;
}
/**
 * Retrieve laboratory orders created by the authenticated doctor
 */
export async function getDoctorLaboratoryOrders(principal, filter) {
    requireAllowedRole(principal, ["doctor"], "Only doctors may query their created orders.");
    assertSafeQueryInput(filter);
    await connectToDatabase();
    const query = {
        doctorId: new mongoose.Types.ObjectId(principal.id),
    };
    if (filter?.status && filter.status !== "ALL") {
        query.status = filter.status;
    }
    return LabOrder.find(query).sort({ orderedAt: -1 });
}
/**
 * Retrieve laboratory orders for the authenticated patient
 */
export async function getPatientLaboratoryOrders(principal, filter) {
    requireAllowedRole(principal, ["patient"], "Only patients may query their laboratory orders.");
    assertSafeQueryInput(filter);
    await connectToDatabase();
    const query = {
        patientId: new mongoose.Types.ObjectId(principal.id),
    };
    if (filter?.status && filter.status !== "ALL") {
        query.status = filter.status;
    }
    return LabOrder.find(query).sort({ orderedAt: -1 });
}
/**
 * Retrieve single laboratory test order by ID with role and facility boundary check
 */
export async function getLaboratoryOrderById(principal, orderId) {
    assertDenyAdminClinicalAccess(principal, "laboratory orders");
    assertSafeIdentifier(orderId, "orderId");
    await connectToDatabase();
    const order = await LabOrder.findOne({ orderId });
    if (!order) {
        throw new NotFoundError(`Lab order '${orderId}' not found.`);
    }
    // Enforce boundary per role
    if (principal.role === "laboratory") {
        assertFacilityMembership(principal, order.targetFacility);
    }
    else if (principal.role === "doctor") {
        if (order.doctorId.toString() !== principal.id) {
            throw new ForbiddenError("You are not authorized to access orders created by another practitioner.");
        }
    }
    else if (principal.role === "patient") {
        if (order.patientId.toString() !== principal.id) {
            throw new ForbiddenError("You are not authorized to view another patient's laboratory orders.");
        }
    }
    else {
        throw new ForbiddenError(`Role '${principal.role}' cannot view clinical laboratory orders.`);
    }
    await logAuditEvent({
        action: "READ_LAB_ORDER",
        principal,
        targetResourceType: "LabOrder",
        targetResourceId: orderId,
        targetPatientId: order.patientId,
        outcome: "ALLOWED",
    });
    return order;
}
/**
 * Submit diagnostic report for an authorized test order and persist to simulated source laboratory
 */
export async function submitDiagnosticReport(principal, orderId, input) {
    requireAllowedRole(principal, ["laboratory"], "Only laboratory technicians may submit diagnostic reports.");
    assertPractitionerApproved(principal, "submitting diagnostic reports");
    assertSafeIdentifier(orderId, "orderId");
    assertSafeQueryInput(input);
    await connectToDatabase();
    const order = await LabOrder.findOne({ orderId });
    if (!order) {
        throw new NotFoundError(`Lab order '${orderId}' not found.`);
    }
    // Enforce facility boundary: lab can only submit for orders assigned to their facility
    assertFacilityMembership(principal, order.targetFacility);
    await assertFacilityApproved(order.targetFacility);
    if (order.status === "COMPLETED") {
        throw new InvalidQueryError("Diagnostic report has already been completed for this order.");
    }
    if (order.status === "CANCELLED") {
        throw new InvalidQueryError("Cannot submit report for a cancelled order.");
    }
    // Validate optional custom FHIR payload if supplied
    if (input.diagnosticReportFhir) {
        const fhir = input.diagnosticReportFhir;
        const validation = validateFhirResource(fhir, {
            expectedPatientId: order.patientId.toString(),
            expectedResourceType: "DiagnosticReport",
        });
        if (!validation.isValid) {
            await logAuditEvent({
                action: "LAB_REPORT_VALIDATION_FAILED",
                principal,
                targetResourceType: "DiagnosticReport",
                targetResourceId: orderId,
                outcome: "DENIED",
                denialReason: "FHIR DiagnosticReport payload failed validation schema",
            });
            const errorMsg = validation.issues.map((i) => i.message).join("; ");
            throw new InvalidQueryError(`Invalid FHIR DiagnosticReport: ${errorMsg}`);
        }
        // Reference validation: verify subject reference links to order's patient
        const subject = fhir.subject;
        if (subject?.reference && subject.reference !== `Patient/${order.patientId.toString()}`) {
            throw new InvalidQueryError("DiagnosticReport subject reference must match order patient.");
        }
        // Verify basedOn reference if provided
        const basedOn = fhir.basedOn;
        if (basedOn && basedOn.length > 0) {
            const matchingRef = basedOn.some((b) => b.reference === `ServiceRequest/${order.orderId}`);
            if (!matchingRef) {
                throw new InvalidQueryError("DiagnosticReport basedOn reference does not match order ID.");
            }
        }
    }
    // Generate canonical record ID
    const reportRecordId = `REC-LAB-${Date.now().toString(36).toUpperCase()}`;
    const careContextId = order.orderId;
    const now = new Date();
    // Resolve simulated source institution ID
    const facility = principal.facility || order.targetFacility;
    let institutionId = "HIP-LAL-003";
    if (facility.toLowerCase().includes("max")) {
        institutionId = "HIP-MAX-001";
    }
    else if (facility.toLowerCase().includes("apollo")) {
        institutionId = "HIP-APOLLO-002";
    }
    else if (facility.toLowerCase().includes("fortis")) {
        institutionId = "HIP-FORTIS-004";
    }
    // Create individual FHIR Observations if structured observations provided
    const observationResults = [];
    if (input.observations && input.observations.length > 0) {
        for (let i = 0; i < input.observations.length; i++) {
            const obs = input.observations[i];
            const obsId = `OBS-${order.orderId}-${i + 1}`;
            const fhirObservation = {
                resourceType: "Observation",
                id: obsId,
                status: "final",
                code: {
                    coding: [{ system: "http://loinc.org", code: obs.code, display: obs.name }],
                    text: obs.name,
                },
                subject: {
                    reference: `Patient/${order.patientId.toString()}`,
                    display: order.patientName,
                },
                effectiveDateTime: now.toISOString(),
                valueQuantity: typeof obs.value === "number" ? {
                    value: obs.value,
                    unit: obs.unit || "unit",
                } : undefined,
                valueString: typeof obs.value === "string" ? obs.value : undefined,
                interpretation: obs.interpretation
                    ? [{ text: obs.interpretation }]
                    : undefined,
                referenceRange: obs.referenceRange
                    ? [{ text: obs.referenceRange }]
                    : undefined,
            };
            // Store Observation at simulated source laboratory
            await SourceInstitutionRecord.create({
                recordId: `SRC-OBS-${Date.now().toString(36).toUpperCase()}-${i}`,
                institutionId,
                institutionName: facility,
                institutionType: "laboratory",
                patientAbhaId: order.patientAbha,
                patientAbhaAddress: order.patientAbha,
                patientName: order.patientName,
                careContextId,
                careContextDescription: `${order.testName} - Component Observation`,
                resourceType: "Observation",
                recordDate: now,
                status: "final",
                fhirResource: fhirObservation,
                isMockData: true,
            });
            observationResults.push({
                reference: `Observation/${obsId}`,
                display: obs.name,
            });
        }
    }
    // Build canonical FHIR R4 DiagnosticReport
    const canonicalDiagnosticReport = input.diagnosticReportFhir || {
        resourceType: "DiagnosticReport",
        id: reportRecordId,
        status: "final",
        code: {
            coding: [
                {
                    system: "http://loinc.org",
                    code: order.testCode,
                    display: order.testName,
                },
            ],
            text: input.title.trim(),
        },
        subject: {
            reference: `Patient/${order.patientId.toString()}`,
            display: order.patientName,
        },
        basedOn: [
            {
                reference: `ServiceRequest/${order.orderId}`,
                display: order.testName,
            },
        ],
        performer: [
            {
                reference: `Organization/${institutionId}`,
                display: facility,
            },
        ],
        effectiveDateTime: now.toISOString(),
        issued: now.toISOString(),
        result: observationResults,
        conclusion: input.summary.trim(),
    };
    // 1. Store DiagnosticReport at simulated source laboratory for ABDM exchange
    await SourceInstitutionRecord.create({
        recordId: `SRC-DR-${Date.now().toString(36).toUpperCase()}`,
        institutionId,
        institutionName: facility,
        institutionType: "laboratory",
        patientAbhaId: order.patientAbha,
        patientAbhaAddress: order.patientAbha,
        patientName: order.patientName,
        careContextId,
        careContextDescription: order.testName,
        resourceType: "DiagnosticReport",
        recordDate: now,
        status: "final",
        fhirResource: canonicalDiagnosticReport,
        isMockData: true,
    });
    // 2. Also register local health record
    await HealthRecord.create({
        recordId: reportRecordId,
        patientId: order.patientId,
        title: input.title.trim(),
        resourceType: "DiagnosticReport",
        date: now,
        providerFacility: facility,
        doctorName: `Verified by ${principal.name} (Lab Specialist)`,
        doctorId: order.doctorId,
        status: "final",
        summary: input.summary.trim(),
        careContextId,
        fhirBundleId: `urn:uuid:${crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2)}`,
        clinicalData: input.testResults || { observations: input.observations },
    });
    // 3. Mark LabOrder as completed
    order.status = "COMPLETED";
    order.completedAt = now;
    order.reportRecordId = reportRecordId;
    await order.save();
    await logAuditEvent({
        action: "SUBMIT_LAB_REPORT",
        principal,
        targetResourceType: "LabOrder",
        targetResourceId: orderId,
        targetPatientId: order.patientId,
        outcome: "ALLOWED",
        metadata: {
            reportRecordId,
            institutionId,
            facility,
            observationsCount: observationResults.length,
        },
    });
    // Notify patient that a diagnostic report is ready (safe clinical summary without lab values)
    await createNotification({
        recipientId: order.patientId,
        recipientAbha: order.patientAbha,
        recipientRole: "patient",
        category: "LAB_REPORT",
        title: "Diagnostic Report Available",
        message: `A new laboratory diagnostic report for '${order.testName}' has been finalized by ${facility}.`,
        relatedResourceId: reportRecordId,
        relatedResourceType: "DiagnosticReport",
        idempotencyKey: `notif-lab-${order.orderId}`,
    }).catch(() => { });
    return {
        order,
        reportRecordId,
        fhirDiagnosticReport: canonicalDiagnosticReport,
    };
}
/**
 * Retrieve previously submitted reports within the laboratory's authorized facility scope
 */
export async function getLaboratorySubmittedReports(principal) {
    requireAllowedRole(principal, ["laboratory"], "Only laboratory technicians may query facility reports.");
    await connectToDatabase();
    const facilityName = principal.facility?.trim() || principal.name?.trim();
    // 1. Fetch from SourceInstitutionRecord (ABDM source store)
    const sourceQuery = { resourceType: "DiagnosticReport" };
    if (facilityName) {
        sourceQuery.$or = [
            { institutionName: facilityName },
            { institutionId: facilityName },
            { institutionName: { $regex: new RegExp(`^${facilityName}$`, "i") } },
        ];
    }
    const sourceReports = await SourceInstitutionRecord.find(sourceQuery).sort({ recordDate: -1 }).limit(100);
    // 2. Fetch from HealthRecord (Direct uploads & verified orders)
    const healthQuery = { resourceType: "DiagnosticReport" };
    const healthOr = [];
    if (facilityName) {
        healthOr.push({ providerFacility: facilityName });
        healthOr.push({ "clinicalData.laboratoryName": facilityName });
        healthOr.push({ "clinicalData.technicianName": facilityName });
    }
    if (principal.name) {
        healthOr.push({ providerFacility: principal.name });
        healthOr.push({ "clinicalData.technicianName": principal.name });
        healthOr.push({ doctorName: { $regex: principal.name, $options: "i" } });
    }
    try {
        healthOr.push({ doctorId: new mongoose.Types.ObjectId(principal.id) });
    }
    catch {
        // ignore
    }
    if (healthOr.length > 0) {
        healthQuery.$or = healthOr;
    }
    const healthReports = await HealthRecord.find(healthQuery)
        .populate("patientId", "name patientId abhaId abhaAddress")
        .sort({ date: -1 })
        .limit(100);
    const seenRecordIds = new Set();
    const combined = [];
    for (const hr of healthReports) {
        const pt = hr.patientId;
        const recId = hr.recordId;
        if (seenRecordIds.has(recId))
            continue;
        seenRecordIds.add(recId);
        const testName = hr.clinicalData?.testName || hr.title;
        const patientName = hr.clinicalData?.patientName || pt?.name || "Patient";
        const patientId = hr.clinicalData?.patientId || pt?.patientId || "";
        combined.push({
            recordId: hr.recordId,
            careContextId: hr.careContextId,
            title: hr.title,
            testName,
            patientName,
            patientId,
            patientAbhaAddress: pt?.abhaAddress || "",
            summary: hr.summary,
            sourceInstitution: hr.providerFacility,
            providerFacility: hr.providerFacility,
            date: hr.date ? hr.date.toISOString() : new Date().toISOString(),
            recordDate: hr.date ? hr.date.toISOString() : new Date().toISOString(),
            status: hr.status,
            testCategory: hr.clinicalData?.testCategory,
            technicianName: hr.clinicalData?.technicianName,
            laboratoryName: hr.clinicalData?.laboratoryName || hr.providerFacility,
            observations: hr.clinicalData?.observations || [],
            testResults: hr.clinicalData?.testResults || {},
            documentAttachment: hr.clinicalData?.documentAttachment,
            pdfAttachment: hr.clinicalData?.pdfAttachment,
            notes: hr.clinicalData?.notes,
            details: hr.clinicalData || {},
            fhirResource: hr.clinicalData,
        });
    }
    for (const sr of sourceReports) {
        const recId = sr.recordId.replace(/^SRC-/, "");
        if (seenRecordIds.has(recId) || seenRecordIds.has(sr.recordId))
            continue;
        seenRecordIds.add(recId);
        seenRecordIds.add(sr.recordId);
        combined.push({
            recordId: sr.recordId,
            careContextId: sr.careContextId,
            title: sr.careContextDescription || "Diagnostic Report",
            testName: sr.careContextDescription,
            patientName: sr.patientName,
            patientId: sr.patientAbhaId || "",
            patientAbhaAddress: sr.patientAbhaAddress,
            summary: sr.fhirResource?.conclusion || "Diagnostic lab report verified.",
            sourceInstitution: sr.institutionName,
            providerFacility: sr.institutionName,
            date: sr.recordDate ? sr.recordDate.toISOString() : new Date().toISOString(),
            recordDate: sr.recordDate ? sr.recordDate.toISOString() : new Date().toISOString(),
            status: sr.status,
            fhirResource: sr.fhirResource,
        });
    }
    return combined;
}
/**
 * Upload a comprehensive laboratory report directly associated with unique Patient ID
 */
export async function uploadDirectLaboratoryReport(principal, input) {
    requireAllowedRole(principal, ["laboratory"], "Only registered diagnostic laboratories may upload test reports.");
    assertPractitionerApproved(principal, "uploading laboratory test reports");
    assertSafeQueryInput(input);
    await connectToDatabase();
    const { resolvePatientUser } = await import("./patients");
    const patient = await resolvePatientUser(input.patientId);
    const facility = input.laboratoryName?.trim() || principal.facility || "Diagnostic Laboratory";
    await assertFacilityApproved(facility);
    const now = input.testDate ? new Date(input.testDate) : new Date();
    const reportRecordId = `REC-LAB-${Date.now().toString(36).toUpperCase()}`;
    const careContextId = input.orderId || `LAB-DOC-${Date.now().toString(36).toUpperCase()}`;
    const summary = input.summary?.trim() ||
        input.notes?.trim() ||
        `${input.testName} completed successfully with verified clinical parameters.`;
    const rawObservations = Array.isArray(input.observations) && input.observations.length > 0
        ? input.observations
        : Array.isArray(input.results)
            ? input.results
            : [];
    const normalizedObservations = rawObservations.map((item, idx) => ({
        code: item.code || `LAB-PARAM-${idx + 1}`,
        name: item.name,
        value: item.value,
        unit: item.unit || "",
        referenceRange: item.referenceRange || "",
        interpretation: item.interpretation || "Normal",
    }));
    const healthRecord = await HealthRecord.create({
        recordId: reportRecordId,
        patientId: patient._id,
        title: `${input.testName}${input.testCategory ? ` (${input.testCategory})` : ""}`,
        resourceType: "DiagnosticReport",
        date: now,
        providerFacility: facility,
        doctorName: `Verified by ${input.technicianName?.trim() || principal.name} (Lab Specialist)`,
        status: "final",
        summary,
        careContextId,
        fhirBundleId: `urn:uuid:${crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2)}`,
        clinicalData: {
            testName: input.testName,
            testCategory: input.testCategory || "Diagnostic Pathology",
            testDate: now.toISOString().split("T")[0],
            observations: normalizedObservations,
            testResults: input.testResults || {},
            technicianName: input.technicianName || principal.name,
            laboratoryName: facility,
            documentAttachment: input.documentAttachment || undefined,
            pdfAttachment: input.pdfAttachment || input.documentAttachment?.title || undefined,
            notes: input.notes || undefined,
            orderId: input.orderId,
            patientId: patient.patientId,
            patientName: patient.name,
        },
    });
    // Also record DiagnosticReport into SourceInstitutionRecord for simulated ABDM discovery
    try {
        await SourceInstitutionRecord.create({
            recordId: `SRC-${reportRecordId}`,
            institutionId: facility.toUpperCase().replace(/\s+/g, "-"),
            institutionName: facility,
            institutionType: "laboratory",
            patientAbhaId: patient.abhaId || patient.patientId,
            patientAbhaAddress: patient.abhaAddress || `${patient.patientId}@abdm`,
            patientName: patient.name,
            careContextId,
            careContextDescription: input.testName,
            resourceType: "DiagnosticReport",
            recordDate: now,
            status: "final",
            fhirResource: {
                resourceType: "DiagnosticReport",
                id: reportRecordId,
                status: "final",
                code: { text: input.testName },
                subject: { display: patient.name, reference: `Patient/${patient.patientId}` },
                conclusion: summary,
                result: normalizedObservations,
            },
            isMockData: false,
        });
    }
    catch (_e) {
        // Non-blocking
    }
    // If orderId was provided, mark LabOrder as completed
    if (input.orderId) {
        try {
            await LabOrder.findOneAndUpdate({ orderId: input.orderId }, { status: "COMPLETED", completedAt: now, reportRecordId });
        }
        catch {
            // Non-blocking
        }
    }
    await logAuditEvent({
        action: "LAB_REPORT_UPLOADED",
        principal,
        targetResourceType: "HealthRecord",
        targetResourceId: reportRecordId,
        targetPatientId: patient._id,
        outcome: "ALLOWED",
        metadata: {
            testName: input.testName,
            facility,
            patientId: patient.patientId,
        },
    });
    await createNotification({
        recipientId: patient._id,
        recipientAbha: patient.abhaAddress || patient.email || "patient@sbx",
        recipientRole: "patient",
        category: "LAB_REPORT",
        title: "New Laboratory Report Available",
        message: `Your ${input.testName} report from ${facility} has been uploaded and is ready to view.`,
        relatedResourceId: reportRecordId,
        relatedResourceType: "DiagnosticReport",
    });
    return { reportRecordId, healthRecord };
}
