import { describe, expect, it, vi } from "vitest";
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
});

describe("mock assessment route handlers", () => {
  it("reports provider configuration without exposing secrets", async () => {
    vi.stubEnv("GOOGLE_CLOUD_VISION_API_KEY", "test-vision-key");
    vi.stubEnv("GEMINI_API_KEY", "test-gemini-key");
    vi.stubEnv("GEMINI_MODEL", "test-model");

    const response = (await health())!;

    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      status: "ready",
      mode: "mock",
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
    const invalid = (await analyzePage(jsonRequest({ kind: "answers" })))!;
    expect(invalid.status).toBe(400);

    const response = (await analyzePage(jsonRequest({
      kind: "answers",
      pageIndex: 2,
      pageCount: 3,
      sourceWidth: 1600,
      sourceHeight: 2200,
      pageHash: "a".repeat(64),
    })))!;

    await expect(response.json()).resolves.toMatchObject({
      kind: "answers",
      pageIndex: 2,
      questions: [],
      answerCandidates: [expect.objectContaining({ id: sampleAnswerCandidates[5].id }), expect.objectContaining({ id: sampleAnswerCandidates[6].id })],
      mocked: true,
    });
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
