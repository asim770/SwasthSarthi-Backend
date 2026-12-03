import crypto from "crypto";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { connectToDatabase } from "@/lib/db/connect";
import { User } from "@/lib/db/models/User";
import { AuthChallenge } from "@/lib/db/models/AuthChallenge";
import { Session } from "@/lib/db/models/Session";
import { SmtpEmailProvider } from "@/lib/email";
import { maskEmailAddress } from "@/lib/auth/otp/phoneUtils";
import { generateRandomOtp, generateSecureToken, hashOtp, hashPassword, hashToken, verifyOtpHash, } from "@/lib/security/crypto";
import { checkRateLimit, clearAllRateLimits } from "@/lib/security/rateLimiter";
import { logAuditEvent } from "@/lib/dal/audit";
import { getCorsHeaders } from "@/lib/api/cors";

export const OTP_TTL_SECONDS = 300; // 5 minutes
export const RESET_TOKEN_TTL_SECONDS = 300; // 5 minutes
export const MAX_OTP_ATTEMPTS = 5;
export const RESEND_COOLDOWN_SECONDS = 60;
export const PASSWORD_POLICY_REGEX = /^(?=.*[A-Za-z])(?=.*\d).*$/;
export const NEUTRAL_OTP_SENT_MESSAGE = "If an account is registered with that email address, a 6-digit verification code has been sent.";

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const unregisteredCooldownMap = new Map();

setInterval(() => {
    const now = Date.now();
    for (const [email, untilMs] of unregisteredCooldownMap.entries()) {
        if (untilMs <= now) {
            unregisteredCooldownMap.delete(email);
        }
    }
}, 60_000).unref();

export class PasswordResetError extends Error {
    status;
    code;
    retryAfterSeconds;
    constructor(status, code, message, retryAfterSeconds) {
        super(message);
        this.name = "PasswordResetError";
        this.status = status;
        this.code = code;
        this.retryAfterSeconds = retryAfterSeconds;
    }
}

export function clearPasswordResetState() {
    unregisteredCooldownMap.clear();
    clearAllRateLimits();
}

function normalizeEmail(email) {
    return String(email || "").trim().toLowerCase();
}

function sanitizeClientIp(clientIp) {
    return String(clientIp || "127.0.0.1").trim() || "127.0.0.1";
}

function validatePasswordStrength(password) {
    if (typeof password !== "string" || password.length < 8) {
        throw new PasswordResetError(400, "WEAK_PASSWORD", "Password must be at least 8 characters long.");
    }
    if (password.length > 128) {
        throw new PasswordResetError(400, "WEAK_PASSWORD", "Password must not exceed 128 characters.");
    }
    if (!PASSWORD_POLICY_REGEX.test(password)) {
        throw new PasswordResetError(400, "WEAK_PASSWORD", "Password must contain at least one letter and at least one number.");
    }
}

export function passwordResetErrorResponse(error, request, fallbackMessage = "Unable to process password reset request.") {
    const corsHeaders = getCorsHeaders(request);
    if (error instanceof ZodError) {
        const firstIssue = error.issues[0]?.message || "Please check your input and try again.";
        return NextResponse.json({
            success: false,
            error: {
                code: "VALIDATION_ERROR",
                message: firstIssue,
                details: error.issues.map((issue) => ({
                    field: issue.path.join("."),
                    message: issue.message,
                    code: issue.code,
                })),
            },
            timestamp: new Date().toISOString(),
        }, { status: 400, headers: corsHeaders });
    }
    if (error instanceof PasswordResetError) {
        const headers = { ...corsHeaders };
        if (error.retryAfterSeconds && error.retryAfterSeconds > 0) {
            headers["Retry-After"] = String(error.retryAfterSeconds);
        }
        return NextResponse.json({
            success: false,
            error: {
                code: error.code,
                message: error.message,
                ...(error.retryAfterSeconds ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
            },
            timestamp: new Date().toISOString(),
        }, { status: error.status, headers });
    }
    const errMsg = error instanceof Error ? error.message.toLowerCase() : "";
    const isDbError = errMsg.includes("mongo") ||
        errMsg.includes("topology") ||
        errMsg.includes("econnrefused") ||
        errMsg.includes("buffering timed out");
    return NextResponse.json({
        success: false,
        error: {
            code: isDbError ? "DATABASE_UNAVAILABLE" : "PASSWORD_RESET_ERROR",
            message: isDbError
                ? "Service is temporarily unavailable. Please try again in a moment."
                : fallbackMessage,
        },
        timestamp: new Date().toISOString(),
    }, { status: isDbError ? 503 : 500, headers: corsHeaders });
}

export class PasswordResetService {
    emailProvider;
    constructor(options = {}) {
        this.emailProvider = options.emailProvider ?? new SmtpEmailProvider();
    }
    setEmailProvider(provider) {
        this.emailProvider = provider;
    }
    resetEmailProvider() {
        this.emailProvider = new SmtpEmailProvider();
    }
    /**
     * Step 1: Validate email, enforce cooldown/rate limits, store hashed 6-digit OTP,
     * and dispatch via Gmail SMTP without leaking whether the email is registered.
     */
    async requestPasswordResetOtp({ email, clientIp, userAgent }) {
        const normalizedEmail = normalizeEmail(email);
        const safeIp = sanitizeClientIp(clientIp);
        const isLocalhost = safeIp === "127.0.0.1" || safeIp === "::1" || safeIp === "localhost";
        const isDevLike = process.env.NODE_ENV !== "production";
        await connectToDatabase();
        const now = new Date();
        const nowMs = now.getTime();
        // Check resend cooldown BEFORE counting against send rate limit
        const existingPending = await AuthChallenge.findOne({
            purpose: "PASSWORD_RESET",
            destination: normalizedEmail,
            status: "PENDING",
            expiresAt: { $gt: now },
        }).sort({ createdAt: -1 });
        if (existingPending?.resendCooldownUntil && existingPending.resendCooldownUntil > now) {
            const retryAfter = Math.max(1, Math.ceil((existingPending.resendCooldownUntil.getTime() - nowMs) / 1000));
            throw new PasswordResetError(429, "RESEND_COOLDOWN_ACTIVE", `Please wait ${retryAfter} seconds before requesting another verification code.`, retryAfter);
        }
        const unregisteredUntil = unregisteredCooldownMap.get(normalizedEmail);
        if (unregisteredUntil && unregisteredUntil > nowMs) {
            const retryAfter = Math.max(1, Math.ceil((unregisteredUntil - nowMs) / 1000));
            throw new PasswordResetError(429, "RESEND_COOLDOWN_ACTIVE", `Please wait ${retryAfter} seconds before requesting another verification code.`, retryAfter);
        }
        // Sliding-window rate limiting per IP and per normalized email
        const ipLimit = checkRateLimit(`pw_reset_ip:${safeIp}`, isDevLike && isLocalhost ? 50 : 10, RATE_LIMIT_WINDOW_MS);
        if (!ipLimit.allowed) {
            throw new PasswordResetError(429, "RATE_LIMIT_EXCEEDED", `Too many password reset requests. Please try again in ${ipLimit.resetInSeconds} seconds.`, ipLimit.resetInSeconds);
        }
        const emailLimit = checkRateLimit(`pw_reset_email:${normalizedEmail}`, 5, RATE_LIMIT_WINDOW_MS);
        if (!emailLimit.allowed) {
            throw new PasswordResetError(429, "RATE_LIMIT_EXCEEDED", `Too many verification code requests for this email. Please wait ${emailLimit.resetInSeconds} seconds.`, emailLimit.resetInSeconds);
        }
        const user = await User.findOne({ email: normalizedEmail });
        if (!user || user.isActive === false || user.accountStatus === "suspended") {
            unregisteredCooldownMap.set(normalizedEmail, nowMs + RESEND_COOLDOWN_SECONDS * 1000);
            await logAuditEvent({
                action: "AUTH_PASSWORD_RESET_REQUESTED_UNREGISTERED",
                outcome: "ALLOWED",
                targetResourceType: "AuthChallenge",
                ipAddress: safeIp,
                userAgent,
                metadata: { maskedEmail: maskEmailAddress(normalizedEmail) },
            }).catch(() => { });
            return {
                message: NEUTRAL_OTP_SENT_MESSAGE,
                expiresInSeconds: OTP_TTL_SECONDS,
                resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
            };
        }
        const otp = generateRandomOtp();
        const challengeId = crypto.randomUUID();
        const otpHash = hashOtp(otp, challengeId);
        const maskedEmail = maskEmailAddress(normalizedEmail);
        const expiresAt = new Date(nowMs + OTP_TTL_SECONDS * 1000);
        const resendCooldownUntil = new Date(nowMs + RESEND_COOLDOWN_SECONDS * 1000);
        const resendCount = existingPending ? (existingPending.resendCount || 0) + 1 : 0;
        const createdChallenge = await AuthChallenge.create({
            challengeId,
            identifier: normalizedEmail,
            channel: "email",
            destination: normalizedEmail,
            maskedDestination: maskedEmail,
            purpose: "PASSWORD_RESET",
            userId: user._id,
            otpHash,
            attempts: 0,
            maxAttempts: MAX_OTP_ATTEMPTS,
            status: "PENDING",
            expiresAt,
            resendCooldownUntil,
            resendCount,
            lastResentAt: now,
            ipAddress: safeIp,
        });
        const deliveryResult = await this.emailProvider.sendOtp({
            destination: normalizedEmail,
            otp,
            ttlSeconds: OTP_TTL_SECONDS,
            maskedDestination: maskedEmail,
            userName: user.name,
            purpose: "PASSWORD_RESET",
        });
        if (!deliveryResult.success) {
            await AuthChallenge.updateOne({ _id: createdChallenge._id }, { $set: { status: "EXPIRED" } });
            await logAuditEvent({
                action: "AUTH_PASSWORD_RESET_OTP_DELIVERY_FAILED",
                outcome: "FAILED",
                targetResourceType: "AuthChallenge",
                targetResourceId: challengeId,
                targetPatientId: user._id,
                denialReason: deliveryResult.error || "Email provider failed to send password reset code",
                ipAddress: safeIp,
                userAgent,
                metadata: {
                    maskedEmail,
                    provider: this.emailProvider.name,
                },
            }).catch(() => { });
            const providerErrLower = String(deliveryResult.error || "").toLowerCase();
            if (providerErrLower.includes("not configured")) {
                throw new PasswordResetError(503, "EMAIL_NOT_CONFIGURED", "Email delivery service is not configured. Please contact system administrator.");
            }
            throw new PasswordResetError(502, "EMAIL_DELIVERY_FAILED", "Unable to send the verification code right now. Please try again shortly.");
        }
        // Invalidate all older pending or unconsumed reset requests for this user/email
        await AuthChallenge.updateMany({
            _id: { $ne: createdChallenge._id },
            purpose: "PASSWORD_RESET",
            $or: [{ userId: user._id }, { destination: normalizedEmail }],
            status: { $in: ["PENDING", "VERIFIED"] },
        }, {
            $set: { status: "EXPIRED" },
            $unset: { resetTokenHash: 1 },
        });
        await logAuditEvent({
            action: "AUTH_PASSWORD_RESET_OTP_SENT",
            outcome: "ALLOWED",
            targetResourceType: "AuthChallenge",
            targetResourceId: challengeId,
            targetPatientId: user._id,
            ipAddress: safeIp,
            userAgent,
            metadata: {
                maskedEmail,
                provider: deliveryResult.provider,
                resendCount,
            },
        }).catch(() => { });
        return {
            message: NEUTRAL_OTP_SENT_MESSAGE,
            expiresInSeconds: OTP_TTL_SECONDS,
            resendCooldownSeconds: RESEND_COOLDOWN_SECONDS,
        };
    }
    /**
     * Step 2: Verify submitted 6-digit OTP for email and issue single-use hashed reset challenge token.
     */
    async verifyPasswordResetOtp({ email, otp, clientIp, userAgent }) {
        const normalizedEmail = normalizeEmail(email);
        const safeIp = sanitizeClientIp(clientIp);
        const isLocalhost = safeIp === "127.0.0.1" || safeIp === "::1" || safeIp === "localhost";
        const isDevLike = process.env.NODE_ENV !== "production";
        const ipVerifyLimit = checkRateLimit(`pw_reset_verify_ip:${safeIp}`, isDevLike && isLocalhost ? 100 : 20, RATE_LIMIT_WINDOW_MS);
        if (!ipVerifyLimit.allowed) {
            throw new PasswordResetError(429, "RATE_LIMIT_EXCEEDED", `Too many verification attempts. Please try again in ${ipVerifyLimit.resetInSeconds} seconds.`, ipVerifyLimit.resetInSeconds);
        }
        const emailVerifyLimit = checkRateLimit(`pw_reset_verify_email:${normalizedEmail}`, 10, RATE_LIMIT_WINDOW_MS);
        if (!emailVerifyLimit.allowed) {
            throw new PasswordResetError(429, "RATE_LIMIT_EXCEEDED", `Too many verification attempts for this email. Please try again in ${emailVerifyLimit.resetInSeconds} seconds.`, emailVerifyLimit.resetInSeconds);
        }
        await connectToDatabase();
        const now = new Date();
        const existing = await AuthChallenge.findOne({
            purpose: "PASSWORD_RESET",
            destination: normalizedEmail,
        }).sort({ createdAt: -1 });
        if (!existing) {
            throw new PasswordResetError(400, "INVALID_OR_EXPIRED_OTP", "The verification code is invalid or has expired.");
        }
        if (existing.status === "VERIFIED" || existing.status === "CONSUMED") {
            throw new PasswordResetError(400, "OTP_ALREADY_USED", "This verification code has already been used. Please request a new code.");
        }
        if (existing.status === "EXHAUSTED" || existing.attempts >= existing.maxAttempts) {
            throw new PasswordResetError(429, "OTP_MAX_ATTEMPTS", "Maximum verification attempts reached. Please request a new verification code.");
        }
        if (existing.status === "EXPIRED" || existing.expiresAt <= now) {
            if (existing.status === "PENDING") {
                existing.status = "EXPIRED";
                await existing.save();
            }
            throw new PasswordResetError(400, "OTP_EXPIRED", "This verification code has expired. Please request a new code.");
        }
        const challenge = await AuthChallenge.findOneAndUpdate({
            _id: existing._id,
            status: "PENDING",
            attempts: { $lt: existing.maxAttempts },
            expiresAt: { $gt: now },
        }, {
            $inc: { attempts: 1 },
        }, { returnDocument: "after" });
        if (!challenge) {
            throw new PasswordResetError(400, "INVALID_OR_EXPIRED_OTP", "This verification code is no longer valid. Please request a new one.");
        }
        const isOtpValid = verifyOtpHash(otp, challenge.challengeId, challenge.otpHash);
        if (!isOtpValid) {
            const attemptsRemaining = Math.max(0, challenge.maxAttempts - challenge.attempts);
            if (challenge.attempts >= challenge.maxAttempts) {
                challenge.status = "EXHAUSTED";
                await challenge.save();
                await logAuditEvent({
                    action: "AUTH_PASSWORD_RESET_OTP_FAILED",
                    outcome: "DENIED",
                    targetResourceType: "AuthChallenge",
                    targetResourceId: challenge.challengeId,
                    targetPatientId: challenge.userId,
                    denialReason: "MAX_ATTEMPTS_EXHAUSTED",
                    ipAddress: safeIp,
                    userAgent,
                    metadata: { attempts: challenge.attempts },
                }).catch(() => { });
                throw new PasswordResetError(429, "OTP_MAX_ATTEMPTS", "Maximum verification attempts reached. Please request a new verification code.");
            }
            await logAuditEvent({
                action: "AUTH_PASSWORD_RESET_OTP_FAILED",
                outcome: "DENIED",
                targetResourceType: "AuthChallenge",
                targetResourceId: challenge.challengeId,
                targetPatientId: challenge.userId,
                denialReason: "INVALID_OTP",
                ipAddress: safeIp,
                userAgent,
                metadata: { attempts: challenge.attempts, attemptsRemaining },
            }).catch(() => { });
            throw new PasswordResetError(400, "INVALID_OTP", `Incorrect verification code. ${attemptsRemaining} attempt(s) remaining.`);
        }
        const resetToken = generateSecureToken(32);
        const resetTokenHash = hashToken(resetToken);
        const resetTokenExpiresAt = new Date(Date.now() + RESET_TOKEN_TTL_SECONDS * 1000);
        const verifiedDoc = await AuthChallenge.findOneAndUpdate({
            _id: challenge._id,
            status: "PENDING",
        }, {
            $set: {
                status: "VERIFIED",
                verifiedAt: new Date(),
                resetTokenHash,
                resetTokenExpiresAt,
            },
        }, { returnDocument: "after" });
        if (!verifiedDoc) {
            throw new PasswordResetError(400, "OTP_ALREADY_USED", "This verification code has already been used. Please request a new code.");
        }
        await logAuditEvent({
            action: "AUTH_PASSWORD_RESET_OTP_VERIFIED",
            outcome: "ALLOWED",
            targetResourceType: "AuthChallenge",
            targetResourceId: challenge.challengeId,
            targetPatientId: challenge.userId,
            ipAddress: safeIp,
            userAgent,
            metadata: { maskedEmail: challenge.maskedDestination },
        }).catch(() => { });
        return {
            resetToken,
            expiresInSeconds: RESET_TOKEN_TTL_SECONDS,
            message: "Verification code confirmed. You may now set your new password.",
        };
    }
    /**
     * Step 3: Validate single-use resetToken, hash & update password, invalidate OTPs,
     * and revoke all active sessions for the user.
     */
    async resetPasswordWithToken({ resetToken, newPassword, clientIp, userAgent }) {
        const safeIp = sanitizeClientIp(clientIp);
        const isLocalhost = safeIp === "127.0.0.1" || safeIp === "::1" || safeIp === "localhost";
        const isDevLike = process.env.NODE_ENV !== "production";
        const ipLimit = checkRateLimit(`pw_reset_complete_ip:${safeIp}`, isDevLike && isLocalhost ? 50 : 10, RATE_LIMIT_WINDOW_MS);
        if (!ipLimit.allowed) {
            throw new PasswordResetError(429, "RATE_LIMIT_EXCEEDED", `Too many password reset attempts. Please try again in ${ipLimit.resetInSeconds} seconds.`, ipLimit.resetInSeconds);
        }
        validatePasswordStrength(newPassword);
        if (!resetToken || typeof resetToken !== "string" || resetToken.trim().length < 32) {
            throw new PasswordResetError(400, "INVALID_RESET_TOKEN", "Invalid or expired password reset session. Please verify your code again.");
        }
        await connectToDatabase();
        const providedHash = hashToken(resetToken.trim());
        const challenge = await AuthChallenge.findOne({
            purpose: "PASSWORD_RESET",
            resetTokenHash: providedHash,
        });
        if (!challenge) {
            throw new PasswordResetError(400, "INVALID_RESET_TOKEN", "Invalid or expired password reset session. Please verify your code again.");
        }
        const hashesMatch = challenge.resetTokenHash.length === providedHash.length &&
            crypto.timingSafeEqual(Buffer.from(challenge.resetTokenHash, "utf8"), Buffer.from(providedHash, "utf8"));
        if (!hashesMatch) {
            throw new PasswordResetError(400, "INVALID_RESET_TOKEN", "Invalid or expired password reset session. Please verify your code again.");
        }
        if (challenge.status === "CONSUMED") {
            throw new PasswordResetError(400, "RESET_TOKEN_USED", "This password reset link has already been used. Please request a new code if needed.");
        }
        const now = new Date();
        if (challenge.status !== "VERIFIED" || !challenge.resetTokenExpiresAt || challenge.resetTokenExpiresAt <= now) {
            await AuthChallenge.updateOne({ _id: challenge._id, status: "VERIFIED" }, { $set: { status: "EXPIRED" } });
            throw new PasswordResetError(400, "RESET_TOKEN_EXPIRED", "Your password reset session has expired. Please verify a new code.");
        }
        const consumedChallenge = await AuthChallenge.findOneAndUpdate({
            _id: challenge._id,
            status: "VERIFIED",
            resetTokenExpiresAt: { $gt: now },
        }, {
            $set: {
                status: "CONSUMED",
                consumedAt: now,
            },
        }, { returnDocument: "after" });
        if (!consumedChallenge) {
            throw new PasswordResetError(400, "RESET_TOKEN_USED", "This password reset session has already been used or expired.");
        }
        const user = await User.findById(challenge.userId);
        if (!user ||
            user.isActive === false ||
            user.accountStatus === "suspended" ||
            !user.email ||
            user.email.toLowerCase() !== challenge.destination.toLowerCase()) {
            throw new PasswordResetError(400, "INVALID_RESET_TOKEN", "Associated account could not be verified for password reset.");
        }
        const newHash = await hashPassword(newPassword);
        await User.updateOne({ _id: user._id }, {
            $set: { passwordHash: newHash },
            $addToSet: { authProviders: "password" },
        });
        // Invalidate all remaining password reset challenges for this user/email
        await AuthChallenge.updateMany({
            _id: { $ne: challenge._id },
            purpose: "PASSWORD_RESET",
            $or: [{ userId: user._id }, { destination: user.email.toLowerCase() }],
            status: { $in: ["PENDING", "VERIFIED"] },
        }, {
            $set: { status: "EXPIRED" },
            $unset: { resetTokenHash: 1 },
        });
        try {
            await Session.deleteMany({ userId: user._id });
        }
        catch (sessionErr) {
            await logAuditEvent({
                action: "AUTH_PASSWORD_RESET_SESSION_REVOCATION_FAILED",
                outcome: "FAILED",
                targetResourceType: "Session",
                targetPatientId: user._id,
                denialReason: sessionErr instanceof Error ? sessionErr.message : "Failed to revoke sessions",
                ipAddress: safeIp,
                userAgent,
            }).catch(() => { });
            throw new PasswordResetError(500, "SESSION_REVOCATION_FAILED", "Your password was updated, but active sessions could not be revoked cleanly. Please sign in again.");
        }
        await logAuditEvent({
            action: "AUTH_PASSWORD_RESET_SUCCESS",
            principal: { id: user._id.toString(), role: user.role },
            targetResourceType: "User",
            targetPatientId: user._id,
            outcome: "ALLOWED",
            ipAddress: safeIp,
            userAgent,
            metadata: {
                patientId: user.patientId,
                challengeId: challenge.challengeId,
            },
        }).catch(() => { });
        return {
            success: true,
            message: "Your password has been reset successfully. You can now sign in with your new password.",
        };
    }
}

export const passwordResetService = new PasswordResetService();
