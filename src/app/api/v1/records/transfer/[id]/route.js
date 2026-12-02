import { requireAuthenticatedUser, handleDalError, } from "@/lib/dal";
import { mockAbdmAdapter } from "@/lib/abdm/mockAdapter";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}
export async function GET(request, { params }) {
    try {
        const { id } = await params;
        const principal = await requireAuthenticatedUser(request);
        const report = await mockAbdmAdapter.getTransferStatus(id, principal);
        return apiSuccess(report, request, { status: 200 });
    }
    catch (err) {
        return handleDalError(err, request);
    }
}
