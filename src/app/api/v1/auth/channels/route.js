import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
import { otpChallengeService } from "@/lib/auth/otp";
export const dynamic = "force-dynamic";
export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}
export async function GET(request) {
    const channelsInfo = otpChallengeService.getAvailableChannels();
    return apiSuccess(channelsInfo, request);
}
