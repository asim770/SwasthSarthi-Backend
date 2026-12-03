import { z } from "zod";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
import { PASSWORD_POLICY_REGEX, passwordResetService, passwordResetErrorResponse, } from "@/lib/auth/passwordResetService";

export const dynamic = "force-dynamic";

const resetPasswordSchema = z.object({
    resetToken: z
        .string({ required_error: "Reset challenge token is required" })
        .trim()
        .min(32, "Valid reset challenge token is required")
        .max(256, "Reset challenge token exceeds maximum length"),
    newPassword: z
        .string({ required_error: "New password is required" })
        .min(8, "Password must be at least 8 characters long")
        .max(128, "Password exceeds maximum length")
        .regex(PASSWORD_POLICY_REGEX, "Password must contain at least one letter and at least one number"),
});

export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}

/**
 * POST /api/v1/auth/reset-password
 * Completes password reset using a verified single-use resetToken and revokes all active sessions.
 */
export async function POST(request) {
    try {
        const body = await request.json().catch(() => ({}));
        const parsed = resetPasswordSchema.parse(body);
        const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || undefined;
        const userAgent = request.headers.get("user-agent") || undefined;
        const result = await passwordResetService.resetPasswordWithToken({
            resetToken: parsed.resetToken,
            newPassword: parsed.newPassword,
            clientIp,
            userAgent,
        });
        return apiSuccess(result, request, { status: 200 });
    }
    catch (error) {
        return passwordResetErrorResponse(error, request, "Password reset failed. Please try again.");
    }
}
