import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { z } from "zod";

import { POST as analyzePage } from "@/app/api/analyze-page/route";
import { POST as grade } from "@/app/api/grade/route";
import { GET as health } from "@/app/api/health/route";
import { POST as map } from "@/app/api/map/route";
import { sampleAnswerCandidates, sampleQuestions } from "@/domain/fixtures";
import { assignAnswerMapping } from "@/domain/mapping";
import { jsonError, parseJson } from "@/lib/api";

const jsonRequest = (body: unknown) => new Request("http://localhost/api/test", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const twoByTwoJpeg = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x02, 0x03,
  0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00, 0xff, 0xd9,
]);

function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const output = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(output).set(bytes);
  return output;
}

function fixtureAnalyzeRequest(
  kind: "questions" | "answers",
  pageIndex: number,
  pageCount: number,
  options: { sourceWidth?: number; sourceHeight?: number; questionIndex?: unknown; bytes?: Uint8Array; mimeType?: "image/jpeg" | "image/png" | "image/webp" } = {},
) {
  const bytes = options.bytes ?? twoByTwoJpeg;
  const form = new FormData();
  form.set("image", new File([copyToArrayBuffer(bytes)], "page.jpg", { type: options.mimeType ?? "image/jpeg" }));
  form.set("kind", kind);
  form.set("pageIndex", String(pageIndex));
  form.set("pageCount", String(pageCount));
  form.set("sourceWidth", String(options.sourceWidth ?? 2));
  form.set("sourceHeight", String(options.sourceHeight ?? 2));
  form.set("sha256", createHash("sha256").update(bytes).digest("hex"));
  if (options.questionIndex !== undefined) form.set("questionIndex", JSON.stringify(options.questionIndex));
  return new Request("http://localhost/api/analyze-page", { method: "POST", body: form });
}

describe("API request helpers", () => {
  it("returns a no-store, parseable error response for known error conditions", async () => {
    const response = jsonError("analysis", "UPSTREAM_UNAVAILABLE", "Vision timed out", true, 503);

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({
      stage: "analysis",
      code: "UPSTREAM_UNAVAILABLE",
      retriable: true,
      requestId: expect.any(String),
    });
  });

  it("distinguishes malformed JSON from a body that fails validation", async () => {
    const schema = z.object({ value: z.number() });
    const malformed = await parseJson(new Request("http://localhost", { method: "POST", body: "{" }), schema);
    const invalid = await parseJson(jsonRequest({ value: "wrong" }), schema);

    if (!("error" in malformed) || !("error" in invalid)) throw new Error("Expected validation errors");
    const malformedError = malformed.error!;
    const invalidError = invalid.error!;
    expect(malformedError.status).toBe(400);
    expect((await malformedError.json()).code).toBe("INVALID_JSON");
    expect((await invalidError.json()).code).toBe("INVALID_REQUEST");
  });

  it("rejects oversized JSON before parsing it", async () => {
    const schema = z.object({ value: z.string() });
    const request = new Request("http://localhost", {
      method: "POST",
      headers: { "content-length": String(9 * 1024 * 1024) },
      body: "{}",
    });
    const result = await parseJson(request, schema);
    if (!("error" in result)) throw new Error("Expected a request-size error");
    const error = result.error;
    if (!error) throw new Error("Expected a response error");
    expect(error.status).toBe(413);
    expect((await error.json()).code).toBe("REQUEST_TOO_LARGE");
  });

  it("caps JSON request bodies even when Content-Length is absent", async () => {
    const request = new Request("http://localhost", { method: "POST", body: JSON.stringify({ value: "0123456789" }) });
    const result = await parseJson(request, z.object({ value: z.string() }), 8);
    if (!("error" in result)) throw new Error("Expected a size error");
    expect(result.error!.status).toBe(413);
    await expect(result.error!.json()).resolves.toMatchObject({ code: "REQUEST_TOO_LARGE" });
  });
});

describe("mock assessment route handlers", () => {
  it("reports provider configuration without exposing secrets", async () => {
    vi.stubEnv("ANALYSIS_MODE", "fixture");
    vi.stubEnv("GOOGLE_CLOUD_VISION_API_KEY", "test-vision-key");
    vi.stubEnv("GEMINI_API_KEY", "test-gemini-key");
    vi.stubEnv("GEMINI_MODEL", "test-model");

    const response = (await health())!;

    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      status: "ready",
      mode: "fixture",
      providers: { visionConfigured: true, geminiConfigured: true, model: "test-model" },
    });
    vi.unstubAllEnvs();
  });

  it("validates mapping requests and returns deterministic fixture mappings", async () => {
    const invalid = (await map(jsonRequest({ questions: [] })))!;
    expect(invalid.status).toBe(400);
    await expect(invalid.json()).resolves.toMatchObject({ stage: "validation", code: "INVALID_REQUEST" });

    const response = (await map(jsonRequest({ questions: sampleQuestions, answerCandidates: sampleAnswerCandidates })))!;
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({
      confidence: "medium",
      unansweredQuestionIds: [sampleQuestions[3].id],
      unmatchedCandidateIds: [sampleAnswerCandidates[6].id],
    });
  });

  it("returns the requested mock page subset and rejects bad analysis input", async () => {
    vi.stubEnv("ANALYSIS_MODE", "fixture");
    const invalid = (await analyzePage(jsonRequest({ kind: "answers" })))!;
    expect(invalid.status).toBe(400);

    const response = (await analyzePage(fixtureAnalyzeRequest("answers", 2, 3)))!;

    await expect(response.json()).resolves.toMatchObject({
      kind: "answers",
      pageIndex: 2,
      questions: [],
      answerCandidates: [expect.objectContaining({ id: sampleAnswerCandidates[5].id }), expect.objectContaining({ id: sampleAnswerCandidates[6].id })],
      mocked: true,
    });
    vi.unstubAllEnvs();
  });

  it("rejects decompression-bomb dimensions, metadata mismatches, and oversized question labels", async () => {
    vi.stubEnv("ANALYSIS_MODE", "fixture");
    const tooLargePng = new Uint8Array([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
      0, 0, 39, 16, 0, 0, 39, 16,
    ]);
    const dimensions = (await analyzePage(fixtureAnalyzeRequest("answers", 0, 1, { bytes: tooLargePng, mimeType: "image/png", sourceWidth: 10_000, sourceHeight: 10_000 })))!;
    expect(dimensions.status).toBe(400);
    await expect(dimensions.json()).resolves.toMatchObject({ code: "INVALID_IMAGE_DIMENSIONS" });

    const mismatch = (await analyzePage(fixtureAnalyzeRequest("answers", 0, 1, { sourceWidth: 3 })))!;
    expect(mismatch.status).toBe(400);
    await expect(mismatch.json()).resolves.toMatchObject({ code: "DIMENSION_MISMATCH" });

    const longLabel = (await analyzePage(fixtureAnalyzeRequest("answers", 0, 1, {
      questionIndex: [{ id: sampleQuestions[0].id, printedLabel: "q".repeat(121) }],
    })))!;
    expect(longLabel.status).toBe(400);
    await expect(longLabel.json()).resolves.toMatchObject({ code: "INVALID_REQUEST" });
    vi.unstubAllEnvs();
  });

  it("rejects grades mapped to another assessment question", async () => {
    const knownMapping = assignAnswerMapping(sampleQuestions[0].id, [sampleAnswerCandidates[1].id]);
    const response = (await grade(jsonRequest({
      questions: sampleQuestions,
      answerCandidates: sampleAnswerCandidates,
      mappings: [{ ...knownMapping, questionId: "40000000-0000-4000-8000-000000000001" }],
    })))!;

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ stage: "grading", code: "UNKNOWN_QUESTION" });
  });
});
