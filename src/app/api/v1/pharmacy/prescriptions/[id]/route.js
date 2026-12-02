import { requireAuthenticatedUser, getPrescriptionById, handleDalError, } from "@/lib/dal";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}
export async function GET(request, { params }) {
    try {
        const { id } = await params;
        const principal = await requireAuthenticatedUser(request);
        const prescription = await getPrescriptionById(principal, id);
        return apiSuccess(prescription, request, { status: 200 });
    }
    catch (err) {
        return handleDalError(err, request);
    }
}
