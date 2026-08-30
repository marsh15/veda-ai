import { describe, expect, it } from "vitest";

import { sampleAnswerCandidates, sampleQuestions } from "@veda-ai/core/fixtures";
import { clearAnswerMapping, mapAnswers, normalizeAnswerLabel } from "@veda-ai/core/mapping";

describe("assessment answer mapping", () => {
  it("normalizes common printed-label forms", () => {
    expect(normalizeAnswerLabel("Q.1")).toBe("1");
    expect(normalizeAnswerLabel("(1)")).toBe("1");
    expect(normalizeAnswerLabel("11(a)")).toBe("11a");
    expect(normalizeAnswerLabel("Q.14 continued")).toBe("14");
  });

  it("maps explicit labels despite the answer-sheet order", () => {
    const result = mapAnswers(sampleQuestions, sampleAnswerCandidates);
    const q11b = result.mappings.find((mapping) => mapping.questionId === sampleQuestions[2].id);
    const q14 = result.mappings.find((mapping) => mapping.questionId === sampleQuestions[5].id);
    expect(q11b).toMatchObject({ status: "answered", basis: "explicit-label" });
    expect(q14).toMatchObject({ status: "answered", basis: "continuation", answerCandidateIds: [sampleAnswerCandidates[4].id, sampleAnswerCandidates[5].id] });
  });

  it("surfaces unanswered questions and unmatched answer labels", () => {
    const result = mapAnswers(sampleQuestions, sampleAnswerCandidates);
    expect(result.unansweredQuestionIds).toContain(sampleQuestions[3].id);
    expect(result.unmatchedCandidateIds).toContain(sampleAnswerCandidates[6].id);
    expect(clearAnswerMapping(sampleQuestions[0].id)).toMatchObject({ status: "unanswered", basis: "user-confirmed", answerCandidateIds: [] });
  });
});
