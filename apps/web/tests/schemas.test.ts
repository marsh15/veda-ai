import { describe, expect, it } from "vitest";

import { sampleAnswerCandidates, sampleQuestions } from "@veda-ai/core/fixtures";
import {
  AnalyzePageRequestSchema,
  AnswerMappingSchema,
  GradeSchema,
  NormalizedRectSchema,
} from "@veda-ai/core/schemas";

describe("assessment contracts", () => {
  it("accepts a normalized rectangle that stays on the page", () => {
    expect(NormalizedRectSchema.parse({ x: 0.1, y: 0.2, width: 0.6, height: 0.7 })).toEqual({
      x: 0.1,
      y: 0.2,
      width: 0.6,
      height: 0.7,
    });
  });

  it("rejects rectangles that overflow a normalized page or include unknown keys", () => {
    expect(() => NormalizedRectSchema.parse({ x: 0.7, y: 0.2, width: 0.4, height: 0.5 })).toThrow("rect must fit within normalized page width");
    expect(() => NormalizedRectSchema.parse({ x: 0, y: 0, width: 0.2, height: 0.2, rotation: 90 })).toThrow();
  });

  it("enforces mapping status invariants", () => {
    const base = {
      questionId: sampleQuestions[0].id,
      answerCandidateIds: [sampleAnswerCandidates[0].id],
      status: "answered" as const,
      basis: "explicit-label" as const,
      confidence: "high" as const,
      conflictReason: null,
    };

    expect(AnswerMappingSchema.parse(base)).toEqual(base);
    expect(() => AnswerMappingSchema.parse({ ...base, status: "unanswered" })).toThrow("unanswered mappings cannot contain answers");
    expect(() => AnswerMappingSchema.parse({ ...base, answerCandidateIds: [] })).toThrow("answered mappings require an answer");
  });

  it("requires analysis requests to use a valid page position and SHA-256 hash", () => {
    const request = {
      kind: "answers" as const,
      pageIndex: 1,
      pageCount: 2,
      sourceWidth: 1600,
      sourceHeight: 2200,
      sha256: "a".repeat(64),
      questionIndex: [{ id: sampleQuestions[0].id, printedLabel: sampleQuestions[0].printedLabel }],
    };

    expect(AnalyzePageRequestSchema.parse(request)).toEqual(request);
    expect(() => AnalyzePageRequestSchema.parse({ ...request, pageIndex: 2 })).toThrow("pageIndex must be lower than pageCount");
    expect(() => AnalyzePageRequestSchema.parse({ ...request, sha256: "not-a-hash" })).toThrow("sha256 must be a SHA-256 hash");
  });

  it("does not permit a numeric grade above the question maximum", () => {
    expect(() => GradeSchema.parse({
      questionId: sampleQuestions[0].id,
      status: "graded",
      score: 3,
      maxScore: 2,
      verdict: "partial",
      feedback: "Fixture feedback",
      confidence: "low",
      assumptions: [],
    })).toThrow("score cannot exceed maxScore");
  });
});
