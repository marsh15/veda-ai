import { randomUUID } from "node:crypto";
import { z } from "zod";

import { ApiErrorSchema } from "@veda-ai/core/schemas";

export const noStoreHeaders = { "Cache-Control": "no-store" };
export const MAX_JSON_REQUEST_BYTES = 8 * 1024 * 1024;

class RequestBodyTooLargeError extends Error {}

function declaredContentLength(request: Request): number | null {
  const value = request.headers.get("content-length");
  if (value === null) return null;
  const length = Number(value);
  return Number.isSafeInteger(length) && length >= 0 ? length : null;
}

/** Read a request body with a byte cap, including clients that omit Content-Length. */
export async function readRequestBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declaredLength = declaredContentLength(request);
  if (declaredLength !== null && declaredLength > maxBytes) throw new RequestBodyTooLargeError();
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw new RequestBodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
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

export async function parseJson<T extends z.ZodType>(request: Request, schema: T, maxBytes = MAX_JSON_REQUEST_BYTES) {
  try {
    const bytes = await readRequestBytes(request, maxBytes);
    const body: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const parsed = schema.safeParse(body);
    return parsed.success ? { data: parsed.data } : { error: jsonError("validation", "INVALID_REQUEST", "The request did not match the expected assessment contract.") };
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return { error: jsonError("validation", "REQUEST_TOO_LARGE", "The request body is too large.", false, 413) };
    return { error: jsonError("validation", "INVALID_JSON", "Send a valid JSON request body.") };
  }
}
