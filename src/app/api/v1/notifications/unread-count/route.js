import { requireAuthenticatedUser, getUnreadNotificationCount, handleDalError, } from "@/lib/dal";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";
export async function OPTIONS(request) {
    return handleCorsPreflight(request);
}
export async function GET(request) {
    try {
        const principal = await requireAuthenticatedUser(request);
        const unreadCount = await getUnreadNotificationCount(principal);
        return apiSuccess({ unreadCount }, request, { status: 200 });
    }
    catch (err) {
        return handleDalError(err, request);
    }
}
