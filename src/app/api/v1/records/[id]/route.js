import { requireAuthenticatedUser, getHealthRecordById, handleDalError } from "@/lib/dal";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}
export async function GET(request, { params }) {
    try {
        const { id } = await params;
        const principal = await requireAuthenticatedUser(request);
        const record = await getHealthRecordById(principal, id);
        return apiSuccess(record, request, { status: 200 });
    }
    catch (err) {
        return handleDalError(err, request);
    }
}
