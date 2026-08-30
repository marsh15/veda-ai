import { describe, expect, it } from "vitest";

import { sampleAnswerCandidates, sampleQuestions } from "@veda-ai/core/fixtures";
import { estimateGrades, gradeInputReferencesKnownQuestions } from "@veda-ai/core/grading";
import { assignAnswerMapping, clearAnswerMapping } from "@veda-ai/core/mapping";
import type { GradeRequest } from "@veda-ai/core/schemas";

function requestWithMappings(mappings: GradeRequest["mappings"]): GradeRequest {
  return { questions: sampleQuestions, answerCandidates: sampleAnswerCandidates, mappings };
}

describe("provisional fixture grading", () => {
  it("marks missing and ambiguous mappings as not gradable", () => {
    const unanswered = clearAnswerMapping(sampleQuestions[0].id);
    const ambiguous = {
      ...assignAnswerMapping(sampleQuestions[1].id, [sampleAnswerCandidates[2].id]),
      status: "needs-review" as const,
      basis: "none" as const,
      confidence: "low" as const,
      conflictReason: "Duplicate answer regions",
    };
    const result = estimateGrades(requestWithMappings([unanswered, ambiguous]));

    expect(result.grades).toEqual([
      expect.objectContaining({ questionId: sampleQuestions[0].id, status: "unanswered", score: 0, verdict: "not-gradable" }),
      expect.objectContaining({ questionId: sampleQuestions[1].id, status: "unavailable", score: null, verdict: "not-gradable" }),
      expect.objectContaining({ questionId: sampleQuestions[2].id, status: "unanswered", score: 0 }),
      expect.objectContaining({ questionId: sampleQuestions[3].id, status: "unanswered", score: 0 }),
      expect.objectContaining({ questionId: sampleQuestions[4].id, status: "unanswered", score: 0 }),
      expect.objectContaining({ questionId: sampleQuestions[5].id, status: "unanswered", score: 0 }),
    ]);
    expect(result.totalScore).toBe(0);
    expect(result.totalMaxScore).toBe(15);
    expect(result.provisional).toBe(true);
  });

  it("uses the diagram heuristic and preserves an unscored question", () => {
    const diagramQuestion = { ...sampleQuestions[4], maxMarks: 4 };
    const noMaximumQuestion = { ...sampleQuestions[0], maxMarks: null };
    const request: GradeRequest = {
      questions: [diagramQuestion, noMaximumQuestion],
      answerCandidates: [sampleAnswerCandidates[3], sampleAnswerCandidates[1]],
      mappings: [
        assignAnswerMapping(diagramQuestion.id, [sampleAnswerCandidates[3].id]),
        assignAnswerMapping(noMaximumQuestion.id, [sampleAnswerCandidates[1].id]),
      ],
    };

    const result = estimateGrades(request);

    expect(result.grades).toEqual([
      expect.objectContaining({ questionId: diagramQuestion.id, status: "graded", score: 3, maxScore: 4, verdict: "partial" }),
      expect.objectContaining({ questionId: noMaximumQuestion.id, status: "graded", score: null, maxScore: null, verdict: "partial" }),
    ]);
    expect(result.totalScore).toBe(3);
    expect(result.totalMaxScore).toBe(4);
  });

  it("does not grade a mapped answer with whitespace-only transcription", () => {
    const unreadable = { ...sampleAnswerCandidates[0], transcription: "   " };
    const result = estimateGrades({
      questions: [sampleQuestions[0]],
      answerCandidates: [unreadable],
      mappings: [assignAnswerMapping(sampleQuestions[0].id, [unreadable.id])],
    });

    expect(result.grades[0]).toMatchObject({ status: "unavailable", score: null, verdict: "not-gradable" });
    expect(result.totalScore).toBeNull();
    expect(result.totalMaxScore).toBeNull();
  });

  it("rejects grade payloads that reference unknown questions", () => {
    const known = assignAnswerMapping(sampleQuestions[0].id, [sampleAnswerCandidates[1].id]);
    const unknown = { ...known, questionId: "30000000-0000-4000-8000-000000000001" };

    expect(gradeInputReferencesKnownQuestions(requestWithMappings([known]))).toBe(true);
    expect(gradeInputReferencesKnownQuestions(requestWithMappings([unknown]))).toBe(false);
  });
});
