import { createHash } from "node:crypto";

import { sampleAnswerCandidates, sampleQuestions } from "@veda-ai/core/fixtures";
import { AnalyzePageRequestSchema, AnalyzePageResultSchema } from "@veda-ai/core/schemas";
import { jsonError, noStoreHeaders, readRequestBytes } from "@/lib/api";
import { hasSafePixelCount, readImageDimensions } from "@/lib/image-dimensions";
import { analyzeLivePage } from "@/server/providers/analyze";
import { getAnalysisMode } from "@/server/providers/config";
import { ProviderError } from "@/server/providers/errors";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_MULTIPART_BYTES = 5 * 1024 * 1024;
const MAX_PREPARED_IMAGE_PIXELS = 4_000_000;
const MAX_QUESTION_INDEX_BYTES = 96 * 1024;
const imageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const FORM_FIELDS = new Set(["image", "kind", "pageIndex", "pageCount", "sourceWidth", "sourceHeight", "sha256", "questionIndex"]);

function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const output = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(output).set(bytes);
  return output;
}

function startsWith(bytes: Uint8Array, prefix: readonly number[]) {
  if (bytes.length < prefix.length) return false;
  for (let index = 0; index < prefix.length; index += 1) if (bytes[index] !== prefix[index]) return false;
  return true;
}

function hasExpectedSignature(bytes: Uint8Array, mimeType: string) {
  if (mimeType === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === "image/png") return startsWith(bytes, PNG_SIGNATURE);
  return mimeType === "image/webp" && bytes.length >= 12 && new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF" && new TextDecoder().decode(bytes.slice(8, 12)) === "WEBP";
}

async function parseMultipartRequest(request: Request) {
  if (!request.headers.get("content-type")?.toLowerCase().includes("multipart/form-data")) return { error: jsonError("validation", "MULTIPART_REQUIRED", "Send the prepared page as multipart form data.") } as const;
  const contentType = request.headers.get("content-type");
  if (!contentType) return { error: jsonError("validation", "MULTIPART_REQUIRED", "Send the prepared page as multipart form data.") } as const;
  let rawBody: Uint8Array;
  try { rawBody = await readRequestBytes(request, MAX_MULTIPART_BYTES); }
  catch { return { error: jsonError("validation", "REQUEST_TOO_LARGE", "The prepared page request is too large.", false, 413) } as const; }
  let form: FormData;
  try { form = await new Request(request.url, { method: "POST", headers: { "content-type": contentType }, body: copyToArrayBuffer(rawBody) }).formData(); } catch { return { error: jsonError("validation", "INVALID_MULTIPART", "The prepared page could not be read.") } as const; }
  const fields = Array.from(form.entries());
  if (fields.some(([name]) => !FORM_FIELDS.has(name)) || new Set(fields.map(([name]) => name)).size !== fields.length) return { error: jsonError("validation", "INVALID_MULTIPART", "Provide each prepared-page field exactly once.") } as const;
  const image = form.get("image");
  if (!(image instanceof File)) return { error: jsonError("validation", "IMAGE_REQUIRED", "Provide one prepared image page.") } as const;
  if (!imageTypes.has(image.type) || image.size === 0 || image.size > MAX_IMAGE_BYTES) return { error: jsonError("validation", "INVALID_IMAGE", "Use a JPEG, PNG, or WebP image page under 4 MB.") } as const;
  const bytes = new Uint8Array(await image.arrayBuffer());
  if (!hasExpectedSignature(bytes, image.type)) return { error: jsonError("validation", "INVALID_IMAGE_SIGNATURE", "The file contents do not match its image type.") } as const;
  const dimensions = readImageDimensions(bytes, image.type as "image/jpeg" | "image/png" | "image/webp");
  if (!dimensions || !hasSafePixelCount(dimensions, MAX_PREPARED_IMAGE_PIXELS)) return { error: jsonError("validation", "INVALID_IMAGE_DIMENSIONS", "The prepared image dimensions are invalid or exceed the pixel limit.") } as const;
  const questionIndexText = form.get("questionIndex");
  let questionIndex: unknown;
  if (typeof questionIndexText === "string" && questionIndexText.length > MAX_QUESTION_INDEX_BYTES) return { error: jsonError("validation", "INVALID_QUESTION_INDEX", "questionIndex is too large.") } as const;
  try { questionIndex = questionIndexText === null || questionIndexText === "" ? undefined : JSON.parse(String(questionIndexText)); } catch { return { error: jsonError("validation", "INVALID_QUESTION_INDEX", "questionIndex must be valid JSON.") } as const; }
  const metadata = AnalyzePageRequestSchema.safeParse({ kind: form.get("kind"), pageIndex: Number(form.get("pageIndex")), pageCount: Number(form.get("pageCount")), sourceWidth: Number(form.get("sourceWidth")), sourceHeight: Number(form.get("sourceHeight")), sha256: form.get("sha256"), questionIndex });
  if (!metadata.success) return { error: jsonError("validation", "INVALID_REQUEST", "The page metadata did not match the assessment contract.") } as const;
  if (metadata.data.sourceWidth !== dimensions.width || metadata.data.sourceHeight !== dimensions.height) return { error: jsonError("validation", "DIMENSION_MISMATCH", "The prepared image dimensions do not match its metadata.") } as const;
  const actualHash = createHash("sha256").update(bytes).digest("hex");
  if (actualHash !== metadata.data.sha256.toLowerCase()) return { error: jsonError("validation", "HASH_MISMATCH", "The prepared page hash does not match its bytes.") } as const;
  return { data: metadata.data, image: { bytes, mimeType: image.type } } as const;
}

function fixtureResult(kind: "questions" | "answers", pageIndex: number) {
  return AnalyzePageResultSchema.parse({
    kind, pageIndex,
    questions: kind === "questions" ? sampleQuestions.filter((question) => question.sourceRegions.some((region) => region.pageIndex === pageIndex)) : [],
    answerCandidates: kind === "answers" ? sampleAnswerCandidates.filter((answer) => answer.regions.some((region) => region.pageIndex === pageIndex)) : [],
    warnings: ["Fixture analysis is active. No provider received this page."], confidence: "medium", mocked: true,
  });
}

export async function POST(request: Request) {
  const parsed = await parseMultipartRequest(request);
  if ("error" in parsed) return parsed.error;
  const mode = getAnalysisMode();
  if (mode === "fixture") return Response.json(fixtureResult(parsed.data.kind, parsed.data.pageIndex), { headers: noStoreHeaders });
  if (mode !== "live") return jsonError("analysis", "LIVE_ANALYSIS_UNAVAILABLE", "Live analysis requires a server-only OpenAI credential.", false, 503);
  try {
    return Response.json(AnalyzePageResultSchema.parse(await analyzeLivePage(parsed.data, parsed.image)), { headers: noStoreHeaders });
  } catch (error) {
    const providerError = error instanceof ProviderError ? error : new ProviderError("ANALYSIS_FAILED", false);
    const message = providerError.code === "OPENAI_AUTH_FAILED"
      ? "OpenAI rejected the server credential. Check the API key and billing configuration."
      : providerError.code === "OPENAI_REQUEST_INVALID"
        ? "OpenAI rejected this page request. Check the configured model and retry."
        : providerError.retriable
          ? "OpenAI is temporarily unavailable or rate-limited. Retry this page."
          : "The page could not be analyzed. Review the image and retry.";
    return jsonError("analysis", providerError.code, message, providerError.retriable, providerError.retriable ? 503 : 502);
  }
}
