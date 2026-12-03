import { z } from "zod";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
import { passwordResetService, passwordResetErrorResponse, } from "@/lib/auth/passwordResetService";

export const dynamic = "force-dynamic";

const verifyResetOtpSchema = z.object({
    email: z
        .string({ required_error: "Email address is required" })
        .trim()
        .email("Please enter a valid email address")
        .max(128, "Email address exceeds maximum length"),
    otp: z
        .string({ required_error: "Verification code is required" })
        .trim()
        .regex(/^\d{6}$/, "Verification code must be exactly 6 digits"),
});

export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}

/**
 * POST /api/v1/auth/verify-reset-otp
 * Verifies the 6-digit password reset Email OTP and issues a single-use reset challenge token.
 */
export async function POST(request) {
    try {
        const body = await request.json().catch(() => ({}));
        const parsed = verifyResetOtpSchema.parse(body);
        const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || undefined;
        const userAgent = request.headers.get("user-agent") || undefined;
        const result = await passwordResetService.verifyPasswordResetOtp({
            email: parsed.email,
            otp: parsed.otp,
            clientIp,
            userAgent,
        });
        return apiSuccess(result, request, { status: 200 });
    }
    catch (error) {
        return passwordResetErrorResponse(error, request, "Unable to verify password reset code.");
    }
}
