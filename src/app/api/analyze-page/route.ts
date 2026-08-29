import { createHash } from "node:crypto";

import { sampleAnswerCandidates, sampleQuestions } from "@/domain/fixtures";
import { AnalyzePageRequestSchema, AnalyzePageResultSchema } from "@/domain/schemas";
import { jsonError, noStoreHeaders } from "@/lib/api";
import { analyzeLivePage } from "@/server/providers/analyze";
import { getAnalysisMode } from "@/server/providers/config";
import { ProviderError } from "@/server/providers/errors";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const imageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

function hasExpectedSignature(bytes: Uint8Array, mimeType: string) {
  if (mimeType === "image/jpeg") return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === "image/png") return bytes.length >= 8 && bytes.slice(0, 8).every((byte, index) => byte === [137, 80, 78, 71, 13, 10, 26, 10][index]);
  return mimeType === "image/webp" && bytes.length >= 12 && new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF" && new TextDecoder().decode(bytes.slice(8, 12)) === "WEBP";
}

async function parseMultipartRequest(request: Request) {
  if (!request.headers.get("content-type")?.toLowerCase().includes("multipart/form-data")) return { error: jsonError("validation", "MULTIPART_REQUIRED", "Send the prepared page as multipart form data.") } as const;
  let form: FormData;
  try { form = await request.formData(); } catch { return { error: jsonError("validation", "INVALID_MULTIPART", "The prepared page could not be read.") } as const; }
  const image = form.get("image");
  if (!(image instanceof File)) return { error: jsonError("validation", "IMAGE_REQUIRED", "Provide one prepared image page.") } as const;
  if (!imageTypes.has(image.type) || image.size === 0 || image.size > MAX_IMAGE_BYTES) return { error: jsonError("validation", "INVALID_IMAGE", "Use a JPEG, PNG, or WebP image page under 4 MB.") } as const;
  const bytes = new Uint8Array(await image.arrayBuffer());
  if (!hasExpectedSignature(bytes, image.type)) return { error: jsonError("validation", "INVALID_IMAGE_SIGNATURE", "The file contents do not match its image type.") } as const;
  const questionIndexText = form.get("questionIndex");
  let questionIndex: unknown;
  try { questionIndex = questionIndexText === null || questionIndexText === "" ? undefined : JSON.parse(String(questionIndexText)); } catch { return { error: jsonError("validation", "INVALID_QUESTION_INDEX", "questionIndex must be valid JSON.") } as const; }
  const metadata = AnalyzePageRequestSchema.safeParse({ kind: form.get("kind"), pageIndex: Number(form.get("pageIndex")), pageCount: Number(form.get("pageCount")), sourceWidth: Number(form.get("sourceWidth")), sourceHeight: Number(form.get("sourceHeight")), sha256: form.get("sha256"), questionIndex });
  if (!metadata.success) return { error: jsonError("validation", "INVALID_REQUEST", "The page metadata did not match the assessment contract.") } as const;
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
  if (mode !== "live") return jsonError("analysis", "LIVE_ANALYSIS_UNAVAILABLE", "Live analysis requires both server-only Vision and Gemini credentials.", false, 503);
  try {
    return Response.json(AnalyzePageResultSchema.parse(await analyzeLivePage(parsed.data, parsed.image)), { headers: noStoreHeaders });
  } catch (error) {
    const providerError = error instanceof ProviderError ? error : new ProviderError("ANALYSIS_FAILED", false);
    return jsonError("analysis", providerError.code, providerError.retriable ? "The analysis provider is temporarily unavailable. Retry this page." : "The page could not be analyzed. Review the image and retry.", providerError.retriable, providerError.retriable ? 503 : 502);
  }
}
