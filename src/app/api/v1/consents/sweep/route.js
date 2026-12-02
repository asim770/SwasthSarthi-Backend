import { requireAuthenticatedUser, requireAllowedRole, sweepExpiredConsents, handleDalError, } from "@/lib/dal";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}
export async function POST(request) {
    try {
        const principal = await requireAuthenticatedUser(request);
        requireAllowedRole(principal, ["admin"], "Only administrators can trigger consent maintenance sweeps.");
        const result = await sweepExpiredConsents();
        return apiSuccess(result, request, { status: 200 });
    }
    catch (err) {
        return handleDalError(err, request);
    }
}
