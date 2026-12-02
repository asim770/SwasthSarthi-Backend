import { z } from "zod";
import { requireAuthenticatedUser, revokeConsent, handleDalError, } from "@/lib/dal";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
const revokeConsentSchema = z.object({
    reason: z.string().max(250).optional(),
});
export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}
export async function POST(request, { params }) {
    try {
        const { id } = await params;
        const principal = await requireAuthenticatedUser(request);
        let body = {};
        try {
            body = await request.json();
        }
        catch {
            body = {};
        }
        const validatedInput = revokeConsentSchema.parse(body);
        const revokedConsent = await revokeConsent(principal, id, validatedInput.reason);
        return apiSuccess(revokedConsent, request, { status: 200 });
    }
    catch (err) {
        return handleDalError(err, request);
    }
}
