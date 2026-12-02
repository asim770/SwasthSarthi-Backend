import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  requireAuthenticatedUser,
  getConsentsForPrincipal,
  createConsentRequest,
  handleDalError,
} from "@/lib/dal";
import { apiSuccess } from "@/lib/api/response";
import { handleCorsPreflight } from "@/lib/api/cors";

const createConsentSchema = z
  .object({
    patientId: z.string().min(1, "patientId is required"),
    purpose: z.string().min(5, "Purpose must be at least 5 characters").max(250).optional(),
    hiTypes: z.array(z.string()).min(1, "At least one hiType is required"),
    dateRangeFrom: z
      .string()
      .optional()
      .transform((v) => (v ? new Date(v) : undefined)),
    dateRangeTo: z
      .string()
      .optional()
      .transform((v) => (v ? new Date(v) : undefined)),
    expiresAt: z
      .string()
      .optional()
      .transform((v) => (v ? new Date(v) : undefined)),
    expireDurationDays: z.number().optional(),
  })
  .transform((data) => {
    const expiresAt =
      data.expiresAt ||
      (data.expireDurationDays
        ? new Date(Date.now() + data.expireDurationDays * 86400000)
        : new Date(Date.now() + 14 * 86400000));
    const dateRangeFrom =
      data.dateRangeFrom || new Date(Date.now() - 5 * 365 * 86400000);
    const dateRangeTo =
      data.dateRangeTo || new Date(Date.now() + 365 * 86400000);
    const purpose =
      (data.purpose && data.purpose.trim()) ||
      "Clinical review, diagnosis, and treatment follow-up";
    return {
      patientId: data.patientId,
      purpose,
      hiTypes: data.hiTypes,
      dateRangeFrom,
      dateRangeTo,
      expiresAt,
    };
  });

export async function OPTIONS(request: NextRequest): Promise<NextResponse> {
  return handleCorsPreflight(request);
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const principal = await requireAuthenticatedUser(request);
    const { searchParams } = new URL(request.url);
    const statusFilter = searchParams.get("status") || undefined;

    const consents = await getConsentsForPrincipal(principal, statusFilter);
    return apiSuccess(consents, request, { status: 200 });
  } catch (err) {
    return handleDalError(err, request);
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const principal = await requireAuthenticatedUser(request);
    const body = await request.json();
    const validatedInput = createConsentSchema.parse(body);

    const consent = await createConsentRequest(principal, validatedInput);
    return apiSuccess(consent, request, { status: 201 });
  } catch (err) {
    return handleDalError(err, request);
  }
}
