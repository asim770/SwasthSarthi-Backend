import { requireAuthenticatedUser, getConsentHistory, handleDalError, } from "@/lib/dal";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}
export async function GET(request, { params }) {
    try {
        const { id } = await params;
        const principal = await requireAuthenticatedUser(request);
        const history = await getConsentHistory(principal, id);
        return apiSuccess(history, request, { status: 200 });
    }
    catch (err) {
        return handleDalError(err, request);
    }
}
