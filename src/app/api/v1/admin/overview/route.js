import { requireAuthenticatedUser, getOperationalHealth, handleDalError } from "@/lib/dal";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}
export async function GET(request) {
    try {
        const principal = await requireAuthenticatedUser(request);
        const health = await getOperationalHealth(principal);
        return apiSuccess(health, request, { status: 200 });
    }
    catch (err) {
        return handleDalError(err, request);
    }
}
