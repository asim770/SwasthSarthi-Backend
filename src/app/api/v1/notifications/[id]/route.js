import { requireAuthenticatedUser, deleteNotification, handleDalError, } from "@/lib/dal";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}
export async function DELETE(request, { params }) {
    try {
        const { id } = await params;
        const principal = await requireAuthenticatedUser(request);
        const result = await deleteNotification(principal, id);
        return apiSuccess(result, request, { status: 200 });
    }
    catch (err) {
        return handleDalError(err, request);
    }
}
