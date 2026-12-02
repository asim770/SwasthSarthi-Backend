import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { connectToDatabase } from "@/lib/db/connect";
import { seedDemoIdentities } from "@/lib/db/seed";
import { User } from "@/lib/db/models/User";
import { ConsentArtifact } from "@/lib/db/models/ConsentArtifact";
import { Notification } from "@/lib/db/models/Notification";
import { TransferredRecordCache } from "@/lib/db/models/TransferredRecordCache";
import { Prescription } from "@/lib/db/models/Prescription";
import { LabOrder } from "@/lib/db/models/LabOrder";
import { HealthRecord } from "@/lib/db/models/HealthRecord";
import { createSession } from "@/lib/auth/session";
import { createConsentRequest, approveConsent, denyConsent, revokeConsent, createLaboratoryOrder, createDoctorConsultation, getAuthorizedFhirBundle, registerInstitution, listDiscoverablePatients, ForbiddenError, ConsentRequiredError, } from "@/lib/dal";
import { GET as patientInfoHandler } from "@/app/api/v1/patients/[id]/info/route";
import { PATCH as patchConsentHandler } from "@/app/api/v1/consents/[id]/route";
import { POST as createConsentRoute } from "@/app/api/v1/consents/route";
function toPrincipal(u, sessionId = "reg-sess") {
    return {
        id: u._id.toString(),
        patientId: u.patientId,
        abhaId: u.abhaId,
        abhaAddress: u.abhaAddress,
        name: u.name,
        role: u.role,
        isActive: u.isActive,
        facility: u.facility,
        specialization: u.specialization,
        verificationStatus: u.verificationStatus,
        sessionId,
    };
}
describe("SwasthSaarthi — E2E Functional & Security Audit Regression Suite", () => {
    let patientUser;
    let doctorUser;
    let otherDoctorUser;
    let patientPrincipal;
    let doctorPrincipal;
    let otherDoctorPrincipal;
    before(async () => {
        await connectToDatabase();
        await seedDemoIdentities();
        const d = await User.findOne({ abhaAddress: "dr.ananya@hpr.sbx" });
        assert.ok(d, "Seeded doctor must exist");
        doctorUser = d;
        // Create/reuse an isolated patient specifically for regression tests so other suites' fixtures are untouched
        let p = await User.findOne({ email: "reg.audit.patient@synthetic.demo" });
        if (!p) {
            p = await User.create({
                patientId: "SS-PAT-998877",
                abhaId: "88-9988-7766-5544",
                abhaAddress: "reg.audit.patient@sbx",
                name: "Regression Audit Patient",
                role: "patient",
                isActive: true,
                accountStatus: "active",
                verificationStatus: "APPROVED",
                phone: "+91-9876500112",
                email: "reg.audit.patient@synthetic.demo",
                gender: "Male",
                dateOfBirth: "1992-05-12",
            });
        }
        patientUser = p;
        // Ensure secondary doctor exists for cross-doctor FHIR IDOR tests
        let d2 = await User.findOne({ abhaAddress: "dr.secondary.audit@hpr.sbx" });
        if (!d2) {
            d2 = await User.create({
                abhaId: "HPR-DEL-AUDIT-002",
                abhaAddress: "dr.secondary.audit@hpr.sbx",
                name: "Dr. Kabir Rao",
                role: "doctor",
                isActive: true,
                phone: "+91-9811112233",
                email: "dr.kabir.audit@synthetic.demo",
                facility: "Fortis Escorts Heart Institute",
                specialization: "General Medicine",
                verificationStatus: "APPROVED",
            });
        }
        otherDoctorUser = d2;
        patientPrincipal = toPrincipal(patientUser, "sess-p");
        doctorPrincipal = toPrincipal(doctorUser, "sess-d1");
        otherDoctorPrincipal = toPrincipal(otherDoctorUser, "sess-d2");
        // Clean only this isolated patient's residual test artifacts
        await ConsentArtifact.deleteMany({
            patientId: patientUser._id,
            requesterDoctorId: doctorUser._id,
        });
        await LabOrder.deleteMany({ patientId: patientUser._id });
        await Prescription.deleteMany({ patientId: patientUser._id });
        // Seed 1 LabOrder & 1 Prescription for test #2 verification
        await LabOrder.create({
            orderId: `LAB-REG-SEED-${Date.now()}`,
            patientId: patientUser._id,
            patientName: patientUser.name,
            patientAbha: patientUser.abhaAddress,
            doctorId: doctorUser._id,
            doctorName: doctorUser.name,
            targetFacility: "Max Super Speciality Hospital, Saket",
            testName: "CBC Regression Panel",
            testCode: "LOINC-58410-2",
            priority: "ROUTINE",
            status: "ORDERED",
            orderedAt: new Date(),
        });
        await Prescription.create({
            prescriptionId: `RX-REG-SEED-${Date.now()}`,
            patientId: patientUser._id,
            patientName: patientUser.name,
            doctorId: doctorUser._id,
            doctorName: doctorUser.name,
            facility: doctorUser.facility || "Apollo Clinics",
            medications: [
                {
                    name: "Paracetamol 500mg",
                    dosage: "500mg",
                    frequency: "SOS",
                    durationDays: 5,
                    route: "oral",
                    quantity: 10,
                    remainingQuantity: 10,
                },
            ],
            status: "ACTIVE",
            totalQuantity: 10,
            dispensedQuantity: 0,
            remainingQuantity: 10,
            maxRefills: 0,
            remainingRefills: 0,
            prescribedAt: new Date(),
            expiresAt: new Date(Date.now() + 86400000 * 30),
        });
    });
    it("1. Patient-approved ('APPROVED') consent authorizes createLaboratoryOrder and createDoctorConsultation", async () => {
        const now = new Date();
        const consent = await createConsentRequest(doctorPrincipal, {
            patientId: patientUser._id.toString(),
            purpose: "Cardiac Risk Evaluation",
            hiTypes: ["DiagnosticReport", "MedicationRequest", "ServiceRequest"].filter((t) => ["DiagnosticReport", "MedicationRequest"].includes(t)),
            dateRangeFrom: new Date(now.getTime() - 86400000 * 30),
            dateRangeTo: now,
            expiresAt: new Date(now.getTime() + 86400000 * 14),
        });
        const approved = await approveConsent(patientPrincipal, consent.consentId, {
            approvedHiTypes: ["DiagnosticReport", "MedicationRequest"],
            note: "Approved for lab and Rx",
        });
        assert.equal(approved.status, "APPROVED");
        const order = await createLaboratoryOrder(doctorPrincipal, {
            patientId: patientUser._id.toString(),
            targetFacility: "Max Super Speciality Hospital, Saket",
            testName: "Lipid Profile Regression",
            testCode: "LOINC-24331-1",
            priority: "ROUTINE",
        });
        assert.ok(order.orderId);
        const consultation = await createDoctorConsultation(doctorPrincipal, {
            patientId: patientUser._id.toString(),
            symptoms: "Mild fatigue",
            clinicalFindings: "BP normal",
            diagnosis: "Dyslipidemia",
            treatmentPlan: "Lipid lowering therapy",
            prescribedMedicines: [
                {
                    name: "Atorvastatin 10mg",
                    dosage: "10mg",
                    frequency: "Once daily",
                    durationDays: 15,
                    quantity: 15,
                },
            ],
        });
        assert.ok(consultation.prescriptionId);
        // Cleanup created lab order, consultation records & rx
        await LabOrder.deleteOne({ _id: order._id });
        await Prescription.deleteOne({ prescriptionId: consultation.prescriptionId });
        await HealthRecord.deleteMany({
            recordId: {
                $in: [
                    consultation.consultationRecord.recordId,
                    `REC-RX-${consultation.prescriptionId}`,
                ],
            },
        });
        await ConsentArtifact.deleteOne({ _id: consent._id });
    });
    it("2. Doctor GET /api/v1/patients/[id]/info returns empty orders/prescriptions without consent, and returns them once approved", async () => {
        await ConsentArtifact.deleteMany({
            patientId: patientUser._id,
            requesterDoctorId: doctorUser._id,
        });
        const docSess = await createSession(doctorUser._id, doctorUser.role);
        const reqNoConsent = new NextRequest(`http://localhost:3000/api/v1/patients/${patientUser.patientId}/info`, { headers: { Cookie: `ss_session=${docSess.rawSessionToken}` } });
        const res1 = await patientInfoHandler(reqNoConsent, {
            params: Promise.resolve({ id: patientUser.patientId || "" }),
        });
        assert.equal(res1.status, 200);
        const body1 = await res1.json();
        assert.deepEqual(body1.data.clinicalRecords, []);
        assert.deepEqual(body1.data.prescriptions, []);
        assert.deepEqual(body1.data.labOrders, []);
        // Now grant consent and re-fetch
        const now = new Date();
        const consent = await createConsentRequest(doctorPrincipal, {
            patientId: patientUser._id.toString(),
            purpose: "Follow-up Review",
            hiTypes: ["DiagnosticReport", "MedicationRequest"],
            dateRangeFrom: new Date(now.getTime() - 86400000 * 365),
            dateRangeTo: now,
            expiresAt: new Date(now.getTime() + 86400000 * 7),
        });
        await approveConsent(patientPrincipal, consent.consentId, {
            approvedHiTypes: ["DiagnosticReport", "MedicationRequest"],
        });
        const reqWithConsent = new NextRequest(`http://localhost:3000/api/v1/patients/${patientUser.patientId}/info`, { headers: { Cookie: `ss_session=${docSess.rawSessionToken}` } });
        const res2 = await patientInfoHandler(reqWithConsent, {
            params: Promise.resolve({ id: patientUser.patientId || "" }),
        });
        assert.equal(res2.status, 200);
        const body2 = await res2.json();
        assert.ok(Array.isArray(body2.data.prescriptions) && body2.data.prescriptions.length >= 1);
        assert.ok(Array.isArray(body2.data.labOrders) && body2.data.labOrders.length >= 1);
        await ConsentArtifact.deleteOne({ _id: consent._id });
    });
    it("3. PATCH /api/v1/consents/[id] rejects invalid status strings with 400", async () => {
        const now = new Date();
        const consent = await createConsentRequest(doctorPrincipal, {
            patientId: patientUser._id.toString(),
            purpose: "Validation Check",
            hiTypes: ["DiagnosticReport"],
            dateRangeFrom: new Date(now.getTime() - 86400000 * 10),
            dateRangeTo: now,
            expiresAt: new Date(now.getTime() + 86400000 * 7),
        });
        const patSess = await createSession(patientUser._id, patientUser.role);
        const req = new NextRequest(`http://localhost:3000/api/v1/consents/${consent.consentId}`, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                Cookie: `ss_session=${patSess.rawSessionToken}`,
            },
            body: JSON.stringify({ status: "BOGUS_VALUE" }),
        });
        const res = await patchConsentHandler(req, {
            params: Promise.resolve({ id: consent.consentId }),
        });
        assert.equal(res.status, 400);
        const body = await res.json();
        assert.equal(body.success, false);
        assert.equal(body.error.code, "VALIDATION_ERROR");
        await ConsentArtifact.deleteOne({ _id: consent._id });
    });
    it("4. FHIR TransferredRecordCache denies Doctor B reading Doctor A's cached bundle", async () => {
        const now = new Date();
        const consent = await createConsentRequest(doctorPrincipal, {
            patientId: patientUser._id.toString(),
            purpose: "ABDM Cache Check",
            hiTypes: ["DiagnosticReport"],
            dateRangeFrom: new Date(now.getTime() - 86400000 * 30),
            dateRangeTo: now,
            expiresAt: new Date(now.getTime() + 86400000 * 7),
        });
        await approveConsent(patientPrincipal, consent.consentId, {
            approvedHiTypes: ["DiagnosticReport"],
        });
        const bundleId = `BND-REG-${Date.now()}`;
        await TransferredRecordCache.create({
            transferId: `TRF-REG-${Date.now()}`,
            bundleId,
            patientId: patientUser._id,
            patientAbhaAddress: patientUser.abhaAddress,
            doctorId: doctorUser._id,
            consentId: consent.consentId,
            hipId: "HIP-MAX-001",
            hipName: "Max Healthcare",
            fhirBundle: { resourceType: "Bundle", id: bundleId, type: "searchset", entry: [] },
            resourceCount: 0,
            cachedAt: now,
            expiresAt: new Date(now.getTime() + 86400000),
            isMockData: true,
        });
        // Doctor A succeeds
        const b1 = await getAuthorizedFhirBundle(doctorPrincipal, bundleId);
        assert.equal(b1.id, bundleId);
        // Doctor B is blocked with ConsentRequiredError (403)
        await assert.rejects(async () => getAuthorizedFhirBundle(otherDoctorPrincipal, bundleId), ConsentRequiredError);
        await TransferredRecordCache.deleteOne({ bundleId });
        await ConsentArtifact.deleteOne({ _id: consent._id });
    });
    it("5. registerInstitution rejects patient role with ForbiddenError (403)", async () => {
        await assert.rejects(async () => registerInstitution(patientPrincipal, {
            name: "Unauthorized Patient Clinic",
            type: "CLINIC",
            facilityId: `FAC-REG-${Date.now()}`,
        }), ForbiddenError);
    });
    it("6. denyConsent and revokeConsent emit notifications to the requesting doctor", async () => {
        const now = new Date();
        const cDeny = await createConsentRequest(doctorPrincipal, {
            patientId: patientUser._id.toString(),
            purpose: "Denial Notice Test",
            hiTypes: ["Observation"],
            dateRangeFrom: new Date(now.getTime() - 86400000 * 10),
            dateRangeTo: now,
            expiresAt: new Date(now.getTime() + 86400000 * 7),
        });
        await denyConsent(patientPrincipal, cDeny.consentId, "Not needed");
        const denyNotif = await Notification.findOne({
            idempotencyKey: `notif-consent-deny-${cDeny.consentId}`,
            recipientId: doctorUser._id,
        });
        assert.ok(denyNotif, "Notification must be sent to doctor on denyConsent");
        const cRevoke = await createConsentRequest(doctorPrincipal, {
            patientId: patientUser._id.toString(),
            purpose: "Revoke Notice Test",
            hiTypes: ["Observation"],
            dateRangeFrom: new Date(now.getTime() - 86400000 * 10),
            dateRangeTo: now,
            expiresAt: new Date(now.getTime() + 86400000 * 7),
        });
        await approveConsent(patientPrincipal, cRevoke.consentId);
        await revokeConsent(patientPrincipal, cRevoke.consentId, "Treatment completed");
        const revokeNotif = await Notification.findOne({
            idempotencyKey: `notif-consent-revoke-${cRevoke.consentId}`,
            recipientId: doctorUser._id,
        });
        assert.ok(revokeNotif, "Notification must be sent to doctor on revokeConsent");
        await Notification.deleteMany({ _id: { $in: [denyNotif._id, revokeNotif._id] } });
        await ConsentArtifact.deleteMany({ _id: { $in: [cDeny._id, cRevoke._id] } });
    });
    it("7. Browser POST with Origin header requires valid x-csrf-token (403 without token, 201 with valid token)", async () => {
        const docSess = await createSession(doctorUser._id, doctorUser.role);
        const payload = {
            patientId: patientUser._id.toString(),
            purpose: "CSRF Protection Verification",
            hiTypes: ["DiagnosticReport"],
            dateRangeFrom: new Date(Date.now() - 86400000 * 7).toISOString(),
            dateRangeTo: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 86400000 * 7).toISOString(),
        };
        const reqMissingCsrf = new NextRequest("http://localhost:3000/api/v1/consents", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Origin: "http://localhost:3000",
                Cookie: `ss_session=${docSess.rawSessionToken}`,
            },
            body: JSON.stringify(payload),
        });
        const resNoCsrf = await createConsentRoute(reqMissingCsrf);
        assert.equal(resNoCsrf.status, 403);
        const reqValidCsrf = new NextRequest("http://localhost:3000/api/v1/consents", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Origin: "http://localhost:3000",
                Cookie: `ss_session=${docSess.rawSessionToken}; ss_csrf=${docSess.csrfToken}`,
                "x-csrf-token": docSess.csrfToken,
            },
            body: JSON.stringify(payload),
        });
        const resValid = await createConsentRoute(reqValidCsrf);
        assert.equal(resValid.status, 201);
        const createdBody = await resValid.json();
        await ConsentArtifact.deleteOne({ consentId: createdBody.data.consentId });
    });
    it("8. listDiscoverablePatients safely handles regex metacharacters without throwing", async () => {
        const results = await listDiscoverablePatients(doctorPrincipal, "(test+[a\\");
        assert.ok(Array.isArray(results));
    });
});
