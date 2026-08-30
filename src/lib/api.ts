import { randomUUID } from "node:crypto";
import { z } from "zod";

import { ApiErrorSchema } from "@/domain/schemas";

export const noStoreHeaders = { "Cache-Control": "no-store" };
const MAX_JSON_BODY_BYTES = 1 * 1024 * 1024;

async function readJsonBodyWithinLimit(request: Request): Promise<string | null> {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_JSON_BODY_BYTES) return null;
  if (!request.body) return "";

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      received += next.value.byteLength;
      if (received > MAX_JSON_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(next.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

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
    const text = await readJsonBodyWithinLimit(request);
    if (text === null) return { error: jsonError("validation", "REQUEST_TOO_LARGE", "The JSON request is too large.", false, 413) };
    const body: unknown = JSON.parse(text);
    const parsed = schema.safeParse(body);
    return parsed.success ? { data: parsed.data } : { error: jsonError("validation", "INVALID_REQUEST", "The request did not match the expected assessment contract.") };
  } catch {
    return { error: jsonError("validation", "INVALID_JSON", "Send a valid JSON request body.") };
  }
}
