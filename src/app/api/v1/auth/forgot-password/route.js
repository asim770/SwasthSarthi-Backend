import { z } from "zod";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
import { passwordResetService, passwordResetErrorResponse, } from "@/lib/auth/passwordResetService";

export const dynamic = "force-dynamic";

const forgotPasswordSchema = z.object({
    email: z
        .string({ required_error: "Email address is required" })
        .trim()
        .email("Please enter a valid email address")
        .max(128, "Email address exceeds maximum length"),
});

export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}

/**
 * POST /api/v1/auth/forgot-password
 * Initiates Password Reset via Email OTP without leaking account existence or OTP values.
 */
export async function POST(request) {
    try {
        const body = await request.json().catch(() => ({}));
        const parsed = forgotPasswordSchema.parse(body);
        const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || undefined;
        const userAgent = request.headers.get("user-agent") || undefined;
        const result = await passwordResetService.requestPasswordResetOtp({
            email: parsed.email,
            clientIp,
            userAgent,
        });
        return apiSuccess(result, request, { status: 200 });
    }
    catch (error) {
        return passwordResetErrorResponse(error, request, "Unable to initiate password reset right now.");
    }
}
