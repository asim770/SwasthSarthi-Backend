import { requireAuthenticatedUser, getAuthorizedFhirBundle, handleDalError, } from "@/lib/dal";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}
export async function GET(request, { params }) {
    try {
        const { id } = await params;
        const principal = await requireAuthenticatedUser(request);
        const bundle = await getAuthorizedFhirBundle(principal, id);
        return apiSuccess(bundle, request, { status: 200 });
    }
    catch (err) {
        return handleDalError(err, request);
    }
}
