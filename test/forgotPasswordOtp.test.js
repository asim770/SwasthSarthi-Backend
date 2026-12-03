import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { NextRequest } from "next/server";
import { connectToDatabase } from "@/lib/db/connect";
import { User } from "@/lib/db/models/User";
import { AuthChallenge } from "@/lib/db/models/AuthChallenge";
import { Session } from "@/lib/db/models/Session";
import { createSession, validateSession } from "@/lib/auth/session";
import { hashPassword, hashToken, verifyPassword } from "@/lib/security/crypto";
import { setEmailTransporter, resetEmailTransporter } from "@/lib/email";
import { passwordResetService, clearPasswordResetState, } from "@/lib/auth/passwordResetService";
import { POST as forgotPasswordHandler } from "@/app/api/v1/auth/forgot-password/route";
import { POST as verifyResetOtpHandler } from "@/app/api/v1/auth/verify-reset-otp/route";
import { POST as resetPasswordHandler } from "@/app/api/v1/auth/reset-password/route";
import { POST as loginHandler } from "@/app/api/v1/auth/login/route";
import { GET as meHandler } from "@/app/api/v1/auth/me/route";

describe("SwasthSaarthi — Forgot Password with Email OTP Security Suite", () => {
    let testUser;
    const testEmail = "reset.otp.patient@example.com";
    const initialPassword = "InitialPassword123";
    const updatedPassword = "UpdatedSecurePassword456";
    let sentEmails = [];

    function installMockEmailProvider(options = {}) {
        sentEmails = [];
        passwordResetService.resetEmailProvider();
        setEmailTransporter({
            verify: async () => true,
            sendMail: async (mailOptions) => {
                if (options.failError) {
                    throw new Error(options.failError);
                }
                const otpMatch = String(mailOptions?.text || "").match(/verification code is:\s*(\d{6})/i);
                sentEmails.push({
                    to: mailOptions.to,
                    from: mailOptions.from,
                    subject: mailOptions.subject,
                    text: mailOptions.text,
                    html: mailOptions.html,
                    otp: otpMatch ? otpMatch[1] : null,
                });
                return {
                    messageId: `<smtp_pw_reset_${sentEmails.length}@swaasthsaarthi.test>`,
                    accepted: [mailOptions.to],
                    rejected: [],
                };
            },
        });
    }

    before(async () => {
        await connectToDatabase();
        await User.deleteMany({ email: testEmail });
        const passwordHash = await hashPassword(initialPassword);
        testUser = await User.create({
            patientId: "SS-PAT-RST999",
            name: "Ananya Sharma",
            email: testEmail,
            passwordHash,
            role: "patient",
            isActive: true,
            isEmailVerified: true,
            phone: "+91-9876500111",
            abhaId: "91-8888-7777-6666",
            abhaAddress: "ananya.reset@sbx",
            authProviders: ["password"],
        });
    });

    beforeEach(async () => {
        clearPasswordResetState();
        await AuthChallenge.deleteMany({
            $or: [{ destination: testEmail }, { userId: testUser._id }],
        });
        await Session.deleteMany({ userId: testUser._id });
        const initialHash = await hashPassword(initialPassword);
        await User.updateOne({ _id: testUser._id }, { $set: { passwordHash: initialHash } });
        installMockEmailProvider();
    });

    after(async () => {
        resetEmailTransporter();
        passwordResetService.resetEmailProvider();
        clearPasswordResetState();
        await AuthChallenge.deleteMany({
            $or: [{ destination: testEmail }, { userId: testUser._id }],
        });
        await Session.deleteMany({ userId: testUser._id });
        await User.deleteMany({ _id: testUser._id });
        await mongoose.disconnect();
    });

    it("1. Rejects invalid email formats with 400 validation error", async () => {
        const req = new NextRequest("http://localhost:4000/api/v1/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "not-a-valid-email" }),
        });
        const res = await forgotPasswordHandler(req);
        assert.equal(res.status, 400);
        const body = await res.json();
        assert.equal(body.success, false);
        assert.equal(body.error.code, "VALIDATION_ERROR");
        assert.equal(sentEmails.length, 0);
    });

    it("2. Generates 6-digit hashed OTP, sends branded Gmail SMTP email via Nodemailer, and never leaks OTP in API response", async () => {
        const req = new NextRequest("http://localhost:4000/api/v1/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: `  ${testEmail.toUpperCase()}  ` }),
        });
        const res = await forgotPasswordHandler(req);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.success, true);
        assert.equal(body.data.devOtp, undefined);
        assert.equal(body.data.challengeId, undefined);
        assert.equal(body.data.resendCooldownSeconds, 60);
        assert.equal(body.data.expiresInSeconds, 300);

        // Verify Nodemailer SMTP email content
        assert.equal(sentEmails.length, 1);
        const email = sentEmails[0];
        assert.equal(email.to, testEmail);
        assert.equal(email.subject, "SwaasthSaarthi - Password Reset Verification Code");
        assert.match(email.otp, /^\d{6}$/);
        assert.ok(email.html.includes("SwaasthSaarthi"));
        assert.ok(email.html.includes("Password Reset Request"));
        assert.ok(email.html.includes(email.otp));
        assert.ok(email.html.includes("5 minutes"));
        assert.ok(email.html.includes("ignore this email"));
        assert.ok(!JSON.stringify(body).includes(email.otp));

        // Verify OTP is hashed in MongoDB (no plaintext OTP stored)
        const challenge = await AuthChallenge.findOne({ destination: testEmail, purpose: "PASSWORD_RESET" });
        assert.ok(challenge);
        assert.equal(challenge.status, "PENDING");
        assert.equal(challenge.maxAttempts, 5);
        assert.equal(challenge.devOtp, undefined);
        assert.notEqual(challenge.otpHash, email.otp);
    });

    it("3. Returns neutral response for unregistered emails without sending an email", async () => {
        const registeredReq = new NextRequest("http://localhost:4000/api/v1/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail }),
        });
        const registeredBody = await (await forgotPasswordHandler(registeredReq)).json();

        const unregisteredReq = new NextRequest("http://localhost:4000/api/v1/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "nobody.unregistered@example.com" }),
        });
        const unregisteredRes = await forgotPasswordHandler(unregisteredReq);
        assert.equal(unregisteredRes.status, 200);
        const unregisteredBody = await unregisteredRes.json();
        assert.equal(unregisteredBody.data.message, registeredBody.data.message);
        assert.equal(sentEmails.length, 1); // Only registered email received a message
    });

    it("4. Handles SMTP email delivery failure safely and expires unusable OTP challenge", async () => {
        installMockEmailProvider({ failError: "SMTP connection refused" });
        const req = new NextRequest("http://localhost:4000/api/v1/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail }),
        });
        const res = await forgotPasswordHandler(req);
        assert.equal(res.status, 502);
        const body = await res.json();
        assert.equal(body.error.code, "EMAIL_DELIVERY_FAILED");

        const challenge = await AuthChallenge.findOne({ destination: testEmail, purpose: "PASSWORD_RESET" });
        assert.equal(challenge?.status, "EXPIRED");
    });

    it("5. Enforces 60-second resend cooldown and invalidates previous OTP upon new request", async () => {
        const makeReq = () => new NextRequest("http://localhost:4000/api/v1/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail }),
        });
        const res1 = await forgotPasswordHandler(makeReq());
        assert.equal(res1.status, 200);
        const firstOtp = sentEmails[0].otp;

        // Immediate resend within 60s must fail with 429
        const res2 = await forgotPasswordHandler(makeReq());
        assert.equal(res2.status, 429);
        const body2 = await res2.json();
        assert.equal(body2.error.code, "RESEND_COOLDOWN_ACTIVE");

        // Simulate 60s cooldown elapsed
        await AuthChallenge.updateMany({ destination: testEmail, purpose: "PASSWORD_RESET" }, { $set: { resendCooldownUntil: new Date(Date.now() - 1000) } });

        const res3 = await forgotPasswordHandler(makeReq());
        assert.equal(res3.status, 200);
        assert.equal(sentEmails.length, 2);

        // Previous OTP must no longer work when newer OTP is active
        const verifyOldReq = new NextRequest("http://localhost:4000/api/v1/auth/verify-reset-otp", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail, otp: firstOtp }),
        });
        const verifyOldRes = await verifyResetOtpHandler(verifyOldReq);
        assert.equal(verifyOldRes.status, 400);
    });

    it("6. Enforces per-email and per-IP rate limiting on OTP requests", async () => {
        for (let i = 0; i < 5; i++) {
            await AuthChallenge.updateMany({ destination: testEmail, purpose: "PASSWORD_RESET" }, { $set: { resendCooldownUntil: new Date(Date.now() - 1000) } });
            const req = new NextRequest("http://localhost:4000/api/v1/auth/forgot-password", {
                method: "POST",
                headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.10" },
                body: JSON.stringify({ email: testEmail }),
            });
            const res = await forgotPasswordHandler(req);
            assert.equal(res.status, 200);
        }
        // 6th request for same email in window triggers RATE_LIMIT_EXCEEDED
        await AuthChallenge.updateMany({ destination: testEmail, purpose: "PASSWORD_RESET" }, { $set: { resendCooldownUntil: new Date(Date.now() - 1000) } });
        const blockedReq = new NextRequest("http://localhost:4000/api/v1/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-forwarded-for": "198.51.100.10" },
            body: JSON.stringify({ email: testEmail }),
        });
        const blockedRes = await forgotPasswordHandler(blockedReq);
        assert.equal(blockedRes.status, 429);
        const blockedBody = await blockedRes.json();
        assert.equal(blockedBody.error.code, "RATE_LIMIT_EXCEEDED");
    });

    it("7. Rejects incorrect OTP and locks challenge after 5 failed verification attempts", async () => {
        await forgotPasswordHandler(new NextRequest("http://localhost:4000/api/v1/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail }),
        }));
        const realOtp = sentEmails[0].otp;
        const wrongOtp = realOtp === "000000" ? "111111" : "000000";

        for (let attempt = 1; attempt <= 4; attempt++) {
            const badRes = await verifyResetOtpHandler(new NextRequest("http://localhost:4000/api/v1/auth/verify-reset-otp", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email: testEmail, otp: wrongOtp }),
            }));
            assert.equal(badRes.status, 400);
            const badBody = await badRes.json();
            assert.equal(badBody.error.code, "INVALID_OTP");
        }

        // 5th wrong attempt locks challenge as EXHAUSTED
        const fifthRes = await verifyResetOtpHandler(new NextRequest("http://localhost:4000/api/v1/auth/verify-reset-otp", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail, otp: wrongOtp }),
        }));
        assert.equal(fifthRes.status, 429);
        const fifthBody = await fifthRes.json();
        assert.equal(fifthBody.error.code, "OTP_MAX_ATTEMPTS");

        // Even real OTP cannot be used once exhausted
        const realAfterLockRes = await verifyResetOtpHandler(new NextRequest("http://localhost:4000/api/v1/auth/verify-reset-otp", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail, otp: realOtp }),
        }));
        assert.equal(realAfterLockRes.status, 429);
    });

    it("8. Rejects expired OTP and reused OTP", async () => {
        await forgotPasswordHandler(new NextRequest("http://localhost:4000/api/v1/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail }),
        }));
        const otp = sentEmails[0].otp;

        // Simulate expired OTP (> 5 minutes)
        await AuthChallenge.updateOne({ destination: testEmail, purpose: "PASSWORD_RESET" }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
        const expiredRes = await verifyResetOtpHandler(new NextRequest("http://localhost:4000/api/v1/auth/verify-reset-otp", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail, otp }),
        }));
        assert.equal(expiredRes.status, 400);
        assert.equal((await expiredRes.json()).error.code, "OTP_EXPIRED");

        // Issue fresh OTP, verify once, then attempt OTP replay
        clearPasswordResetState();
        await AuthChallenge.deleteMany({ destination: testEmail, purpose: "PASSWORD_RESET" });
        await forgotPasswordHandler(new NextRequest("http://localhost:4000/api/v1/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail }),
        }));
        const freshOtp = sentEmails[1].otp;
        const firstVerify = await verifyResetOtpHandler(new NextRequest("http://localhost:4000/api/v1/auth/verify-reset-otp", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail, otp: freshOtp }),
        }));
        assert.equal(firstVerify.status, 200);

        const replayVerify = await verifyResetOtpHandler(new NextRequest("http://localhost:4000/api/v1/auth/verify-reset-otp", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail, otp: freshOtp }),
        }));
        assert.equal(replayVerify.status, 400);
        assert.equal((await replayVerify.json()).error.code, "OTP_ALREADY_USED");
    });

    it("9. Completes password reset, hashes password in MongoDB, revokes all active sessions, blocks token reuse, and allows login with new password", async () => {
        // Establish two active sessions for the user before password reset
        const sess1 = await createSession(testUser._id, testUser.role);
        const sess2 = await createSession(testUser._id, testUser.role);
        assert.ok(await validateSession(new NextRequest("http://localhost:4000/api/v1/auth/me", { headers: { Cookie: `ss_session=${sess1.rawSessionToken}` } })));

        // Step 1: Request OTP
        await forgotPasswordHandler(new NextRequest("http://localhost:4000/api/v1/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail }),
        }));
        const otp = sentEmails[0].otp;

        // Step 2: Verify OTP
        const verifyRes = await verifyResetOtpHandler(new NextRequest("http://localhost:4000/api/v1/auth/verify-reset-otp", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail, otp }),
        }));
        assert.equal(verifyRes.status, 200);
        const { resetToken } = (await verifyRes.json()).data;
        assert.ok(resetToken);

        // Ensure raw resetToken is NOT stored in MongoDB — only its hash
        const verifiedDoc = await AuthChallenge.findOne({ destination: testEmail, purpose: "PASSWORD_RESET" });
        assert.equal(verifiedDoc?.status, "VERIFIED");
        assert.equal(verifiedDoc?.resetTokenHash, hashToken(resetToken));
        assert.notEqual(verifiedDoc?.resetTokenHash, resetToken);

        // Reject weak password
        const weakRes = await resetPasswordHandler(new NextRequest("http://localhost:4000/api/v1/auth/reset-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ resetToken, newPassword: "weak" }),
        }));
        assert.equal(weakRes.status, 400);

        // Reject invalid resetToken
        const badTokenRes = await resetPasswordHandler(new NextRequest("http://localhost:4000/api/v1/auth/reset-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ resetToken: "a".repeat(64), newPassword: updatedPassword }),
        }));
        assert.equal(badTokenRes.status, 400);

        // Step 3: Reset password with valid token
        const resetRes = await resetPasswordHandler(new NextRequest("http://localhost:4000/api/v1/auth/reset-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ resetToken, newPassword: updatedPassword }),
        }));
        assert.equal(resetRes.status, 200);

        // Token cannot be reused
        const reuseTokenRes = await resetPasswordHandler(new NextRequest("http://localhost:4000/api/v1/auth/reset-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ resetToken, newPassword: "AnotherPassword789" }),
        }));
        assert.equal(reuseTokenRes.status, 400);
        assert.equal((await reuseTokenRes.json()).error.code, "RESET_TOKEN_USED");

        // Verify password is securely hashed in MongoDB
        const reloadedUser = await User.findById(testUser._id).select("+passwordHash");
        assert.ok(reloadedUser?.passwordHash);
        assert.notEqual(reloadedUser.passwordHash, updatedPassword);
        assert.equal(await verifyPassword(updatedPassword, reloadedUser.passwordHash), true);

        // Existing active sessions must be revoked
        const meRes1 = await meHandler(new NextRequest("http://localhost:4000/api/v1/auth/me", {
            headers: { Cookie: `ss_session=${sess1.rawSessionToken}` },
        }));
        assert.equal(meRes1.status, 401);
        const meRes2 = await meHandler(new NextRequest("http://localhost:4000/api/v1/auth/me", {
            headers: { Cookie: `ss_session=${sess2.rawSessionToken}` },
        }));
        assert.equal(meRes2.status, 401);
        assert.equal(await Session.countDocuments({ userId: testUser._id }), 0);

        // Old password fails; new password logs in normally
        const oldLoginRes = await loginHandler(new NextRequest("http://localhost:4000/api/v1/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identifier: testEmail, password: initialPassword }),
        }));
        assert.equal(oldLoginRes.status, 401);

        const newLoginRes = await loginHandler(new NextRequest("http://localhost:4000/api/v1/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identifier: testEmail, password: updatedPassword }),
        }));
        assert.equal(newLoginRes.status, 200);
    });

    it("10. Rejects expired resetToken even after OTP verification", async () => {
        await forgotPasswordHandler(new NextRequest("http://localhost:4000/api/v1/auth/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail }),
        }));
        const otp = sentEmails[0].otp;
        const verifyRes = await verifyResetOtpHandler(new NextRequest("http://localhost:4000/api/v1/auth/verify-reset-otp", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: testEmail, otp }),
        }));
        const { resetToken } = (await verifyRes.json()).data;

        await AuthChallenge.updateOne({ destination: testEmail, purpose: "PASSWORD_RESET" }, { $set: { resetTokenExpiresAt: new Date(Date.now() - 1000) } });

        const expiredTokenRes = await resetPasswordHandler(new NextRequest("http://localhost:4000/api/v1/auth/reset-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ resetToken, newPassword: updatedPassword }),
        }));
        assert.equal(expiredTokenRes.status, 400);
        assert.equal((await expiredTokenRes.json()).error.code, "RESET_TOKEN_EXPIRED");
    });

    it("11. Returns 503 EMAIL_NOT_CONFIGURED and expires challenge when SMTP credentials are missing", async () => {
        const prevUser = process.env.SMTP_USER;
        const prevPass = process.env.SMTP_PASS;
        resetEmailTransporter();
        process.env.SMTP_USER = "";
        process.env.SMTP_PASS = "";
        try {
            const res = await forgotPasswordHandler(new NextRequest("http://localhost:4000/api/v1/auth/forgot-password", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email: testEmail }),
            }));
            assert.equal(res.status, 503);
            const body = await res.json();
            assert.equal(body.error.code, "EMAIL_NOT_CONFIGURED");

            const challenge = await AuthChallenge.findOne({ destination: testEmail, purpose: "PASSWORD_RESET" });
            assert.equal(challenge?.status, "EXPIRED");
        }
        finally {
            if (prevUser === undefined)
                delete process.env.SMTP_USER;
            else
                process.env.SMTP_USER = prevUser;
            if (prevPass === undefined)
                delete process.env.SMTP_PASS;
            else
                process.env.SMTP_PASS = prevPass;
        }
    });
});
