import { requireAuthenticatedUser, markAllNotificationsAsRead, handleDalError, } from "@/lib/dal";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}
export async function POST(request) {
    try {
        const principal = await requireAuthenticatedUser(request);
        const result = await markAllNotificationsAsRead(principal);
        return apiSuccess(result, request, { status: 200 });
    }
    catch (err) {
        return handleDalError(err, request);
    }
}
