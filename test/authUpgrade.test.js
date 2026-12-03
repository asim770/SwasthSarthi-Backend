import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { connectToDatabase } from "../src/lib/db/connect";
import { User } from "../src/lib/db/models/User";
import { POST as googleAuthHandler } from "../src/app/api/v1/auth/google/route";
import { POST as signupHandler } from "../src/app/api/v1/auth/signup/route";
import { POST as loginHandler } from "../src/app/api/v1/auth/login/route";
import { POST as verifyEmailHandler } from "../src/app/api/v1/auth/verify-email/route";
import { POST as forgotPasswordHandler } from "../src/app/api/v1/auth/forgot-password/route";
import { POST as verifyResetOtpHandler } from "../src/app/api/v1/auth/verify-reset-otp/route";
import { POST as resetPasswordHandler } from "../src/app/api/v1/auth/reset-password/route";
import { passwordResetService, clearPasswordResetState } from "../src/lib/auth/passwordResetService";
import { setEmailTransporter, resetEmailTransporter } from "../src/lib/email";
import { AuthChallenge } from "../src/lib/db/models/AuthChallenge";
import { NextRequest } from "next/server";
describe("SwasthSaarthi — Authentication System Upgrade Suite", () => {
    before(async () => {
        await connectToDatabase();
        // Clean up test-specific accounts
        await User.deleteMany({
            email: {
                $in: [
                    "test.google.patient@example.com",
                    "test.manual.patient@example.com",
                    "test.linking.patient@example.com",
                    "unregistered@example.com",
                ],
            },
        });
    });
    test("1. Google OAuth Registration automatically creates account and assigns unique Patient ID", async () => {
        const mockToken = "mock-google-token:goog999888:test.google.patient@example.com";
        const req = new NextRequest("http://localhost:3000/api/v1/auth/google", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                credential: mockToken,
                mode: "register",
            }),
        });
        const res = await googleAuthHandler(req);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.success, true);
        assert.ok(body.data.user.patientId, "Patient ID must be assigned");
        assert.ok(body.data.user.patientId.startsWith("SS-PAT-") || body.data.user.patientId.startsWith("PID-"), "Patient ID must follow SS-PAT or PID format");
        assert.equal(body.data.user.email, "test.google.patient@example.com");
        assert.deepEqual(body.data.user.authProviders, ["google"]);
        assert.equal(body.data.user.accountStatus, "active");
        assert.equal(body.data.user.isEmailVerified, true);
        // Verify persisted record in MongoDB
        const userDoc = await User.findOne({ email: "test.google.patient@example.com" });
        assert.ok(userDoc);
        assert.equal(userDoc?.googleSubject, "goog999888");
    });
    test("2. Google OAuth Login identifies existing account using Google subject identifier", async () => {
        const mockToken = "mock-google-token:goog999888:test.google.patient@example.com";
        const req = new NextRequest("http://localhost:3000/api/v1/auth/google", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                credential: mockToken,
                mode: "login",
            }),
        });
        const res = await googleAuthHandler(req);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.success, true);
        assert.equal(body.data.user.email, "test.google.patient@example.com");
    });
    test("3. Google OAuth Login auto-provisions patient account when identity is new", async () => {
        const mockToken = "mock-google-token:unknown999:unregistered@example.com";
        const req = new NextRequest("http://localhost:3000/api/v1/auth/google", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                credential: mockToken,
                mode: "login",
            }),
        });
        const res = await googleAuthHandler(req);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.success, true);
        assert.equal(body.data.isNewUser, true);
        assert.ok(body.data.user.patientId, "Auto-provisioned patient must have a Patient ID");
        assert.equal(body.data.user.email, "unregistered@example.com");
        const userDoc = await User.findOne({ email: "unregistered@example.com" });
        assert.ok(userDoc, "Auto-provisioned Google user should be persisted in MongoDB");
    });
    let manualPatientId = "";
    let emailVerificationChallengeId = "";
    let emailVerificationOtp = "";
    test("4. Manual Email Registration validates password strength and creates pending account with Patient ID", async () => {
        // 4a. Rejects weak password
        const weakReq = new NextRequest("http://localhost:3000/api/v1/auth/signup", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                name: "Aman Verma",
                email: "test.manual.patient@example.com",
                password: "weak", // < 8 chars
                phone: "+91-9876543220",
            }),
        });
        const weakRes = await signupHandler(weakReq);
        assert.equal(weakRes.status, 400);
        // 4b. Valid registration
        const validReq = new NextRequest("http://localhost:3000/api/v1/auth/signup", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                name: "Aman Verma",
                email: "test.manual.patient@example.com",
                password: "StrongPassword123!",
                confirmPassword: "StrongPassword123!",
                phone: "+91-9876543220",
            }),
        });
        const res = await signupHandler(validReq);
        assert.equal(res.status, 201);
        const body = await res.json();
        assert.equal(body.success, true);
        assert.equal(body.data.requiresVerification, true);
        assert.ok(body.data.patientId);
        manualPatientId = body.data.patientId;
        emailVerificationChallengeId = body.data.challengeId;
        emailVerificationOtp = body.data.devOtp || "123456";
        // Verify account status is pending_verification
        const pendingUser = await User.findOne({ email: "test.manual.patient@example.com" });
        assert.ok(pendingUser);
        assert.equal(pendingUser?.accountStatus, "pending_verification");
        assert.equal(pendingUser?.isEmailVerified, false);
    });
    test("5. Unverified manual account cannot log in before email verification", async () => {
        const req = new NextRequest("http://localhost:3000/api/v1/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                identifier: "test.manual.patient@example.com",
                password: "StrongPassword123!",
            }),
        });
        const res = await loginHandler(req);
        assert.equal(res.status, 403);
        const body = await res.json();
        assert.equal(body.error.code, "EMAIL_VERIFICATION_REQUIRED");
    });
    test("6. Email verification OTP activates account and establishes session", async () => {
        const req = new NextRequest("http://localhost:3000/api/v1/auth/verify-email", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                challengeId: emailVerificationChallengeId,
                otp: emailVerificationOtp,
                email: "test.manual.patient@example.com",
            }),
        });
        const res = await verifyEmailHandler(req);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.success, true);
        assert.equal(body.data.user.accountStatus, "active");
        assert.equal(body.data.user.isEmailVerified, true);
        assert.equal(body.data.patientId, manualPatientId);
        // Verify in database
        const activeUser = await User.findOne({ email: "test.manual.patient@example.com" });
        assert.equal(activeUser?.accountStatus, "active");
        assert.equal(activeUser?.isEmailVerified, true);
    });
    test("7. Patient can log in using unique Patient ID + password", async () => {
        const req = new NextRequest("http://localhost:3000/api/v1/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                identifier: manualPatientId,
                password: "StrongPassword123!",
            }),
        });
        const res = await loginHandler(req);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.success, true);
        assert.equal(body.data.user.patientId, manualPatientId);
    });
    test("8. Patient can log in using registered Email + password", async () => {
        const req = new NextRequest("http://localhost:3000/api/v1/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                identifier: "test.manual.patient@example.com",
                password: "StrongPassword123!",
            }),
        });
        const res = await loginHandler(req);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.success, true);
        assert.equal(body.data.user.patientId, manualPatientId);
    });
    test("9. Duplicate registration with same normalized email is rejected with 409", async () => {
        const req = new NextRequest("http://localhost:3000/api/v1/auth/signup", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                name: "Duplicate User",
                email: "TEST.MANUAL.PATIENT@EXAMPLE.COM", // uppercase to test normalization
                password: "AnotherPassword123!",
            }),
        });
        const res = await signupHandler(req);
        assert.equal(res.status, 409);
        const body = await res.json();
        assert.equal(body.error.code, "EMAIL_ALREADY_EXISTS");
    });
    test("10. Forgot Password workflow sends Email OTP, verifies OTP, and allows password reset", async () => {
        const targetPid = manualPatientId || "PID-10000001";
        const targetEmail = "test.manual.patient@example.com";
        clearPasswordResetState();
        await AuthChallenge.deleteMany({ destination: targetEmail, purpose: "PASSWORD_RESET" });
        let capturedOtp = "";
        passwordResetService.resetEmailProvider();
        setEmailTransporter({
            verify: async () => true,
            sendMail: async (mailOptions) => {
                const match = String(mailOptions?.text || "").match(/verification code is:\s*(\d{6})/i);
                if (match) {
                    capturedOtp = match[1];
                }
                return {
                    messageId: "<smtp_upgrade_test_1@swaasthsaarthi.test>",
                    accepted: [mailOptions.to],
                    rejected: [],
                };
            },
        });
        try {
            // 10a. Request password reset OTP
            const forgotReq = new NextRequest("http://localhost:3000/api/v1/auth/forgot-password", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    email: targetEmail,
                }),
            });
            const forgotRes = await forgotPasswordHandler(forgotReq);
            assert.equal(forgotRes.status, 200);
            const forgotBody = await forgotRes.json();
            assert.equal(forgotBody.data.devOtp, undefined);
            assert.match(capturedOtp, /^\d{6}$/);
            // 10b. Verify OTP and obtain single-use resetToken
            const verifyReq = new NextRequest("http://localhost:3000/api/v1/auth/verify-reset-otp", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    email: targetEmail,
                    otp: capturedOtp,
                }),
            });
            const verifyRes = await verifyResetOtpHandler(verifyReq);
            assert.equal(verifyRes.status, 200);
            const verifyBody = await verifyRes.json();
            assert.ok(verifyBody.data.resetToken);
            // 10c. Complete password reset
            const resetReq = new NextRequest("http://localhost:3000/api/v1/auth/reset-password", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    resetToken: verifyBody.data.resetToken,
                    newPassword: "BrandNewPassword2026!",
                }),
            });
            const resetRes = await resetPasswordHandler(resetReq);
            assert.equal(resetRes.status, 200);
            // 10d. Old password is now rejected
            const oldLoginReq = new NextRequest("http://localhost:3000/api/v1/auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    identifier: targetPid,
                    password: "StrongPassword123!",
                }),
            });
            const oldLoginRes = await loginHandler(oldLoginReq);
            assert.equal(oldLoginRes.status, 401);
            // 10e. New password succeeds
            const newLoginReq = new NextRequest("http://localhost:3000/api/v1/auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    identifier: targetPid,
                    password: "BrandNewPassword2026!",
                }),
            });
            const newLoginRes = await loginHandler(newLoginReq);
            assert.equal(newLoginRes.status, 200);
        }
        finally {
            resetEmailTransporter();
            passwordResetService.resetEmailProvider();
        }
    });
});
