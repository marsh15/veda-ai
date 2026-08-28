import { randomUUID } from "node:crypto";
import { z } from "zod";

import { ApiErrorSchema } from "@/domain/schemas";

export const noStoreHeaders = { "Cache-Control": "no-store" };

export function jsonError(
  stage: z.infer<typeof ApiErrorSchema>["stage"],
  code: string,
  message: string,
  retriable = false,
  status = 400,
) {
  const body = ApiErrorSchema.parse({
    requestId: randomUUID(),
    stage,
    code,
    message,
    retriable,
  });
  return Response.json(body, { status, headers: noStoreHeaders });
}

export async function parseJson<T extends z.ZodType>(request: Request, schema: T) {
  try {
    const body: unknown = await request.json();
    const parsed = schema.safeParse(body);
    return parsed.success ? { data: parsed.data } : { error: jsonError("validation", "INVALID_REQUEST", "The request did not match the expected assessment contract.") };
  } catch {
    return { error: jsonError("validation", "INVALID_JSON", "Send a valid JSON request body.") };
  }
}
