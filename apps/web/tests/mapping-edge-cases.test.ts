import { describe, expect, it } from "vitest";

import { sampleAnswerCandidates, sampleQuestions } from "@veda-ai/core/fixtures";
import {
  assignAnswerMapping,
  clearAnswerMapping,
  mapAnswers,
  normalizeAnswerLabel,
} from "@veda-ai/core/mapping";
import type { AnswerCandidate, Question } from "@veda-ai/core/schemas";

const answer = (overrides: Partial<AnswerCandidate> = {}): AnswerCandidate => ({
  ...sampleAnswerCandidates[0],
  id: "10000000-0000-4000-8000-000000000001",
  printedLabel: null,
  normalizedLabel: null,
  transcription: "A closed circuit lets current flow through the bulb.",
  visualDescription: null,
  ...overrides,
});

const question = (overrides: Partial<Question> = {}): Question => ({
  ...sampleQuestions[0],
  id: "20000000-0000-4000-8000-000000000001",
  printedLabel: "Q.7",
  number: "7",
  part: null,
  text: "Explain how a closed circuit makes a bulb glow.",
  effectiveText: "Explain how a closed circuit makes a bulb glow.",
  ...overrides,
});

describe("mapping edge cases", () => {
  it("removes common question prefixes, punctuation, and continuation suffixes", () => {
    expect(normalizeAnswerLabel("Question 11(a)")) .toBe("11a");
    expect(normalizeAnswerLabel("ques. 11 a cont.")) .toBe("11a");
    expect(normalizeAnswerLabel("---")).toBeNull();
    expect(normalizeAnswerLabel(null)).toBeNull();
  });

  it("holds duplicate explicit labels for review and does not report them as unmatched", () => {
    const target = question();
    const first = answer({
      id: "10000000-0000-4000-8000-000000000002",
      printedLabel: "Q.7",
      normalizedLabel: "7",
    });
    const second = answer({
      id: "10000000-0000-4000-8000-000000000003",
      printedLabel: "(7)",
      normalizedLabel: "7",
    });

    const result = mapAnswers([target], [first, second]);

    expect(result.mappings).toEqual([
      expect.objectContaining({
        questionId: target.id,
        answerCandidateIds: [first.id, second.id],
        status: "needs-review",
        basis: "none",
        conflictReason: "Duplicate explicit label Q.7",
      }),
    ]);
    expect(result.conflicts).toEqual(["Multiple answers use explicit label Q.7."]);
    expect(result.unmatchedCandidateIds).toEqual([]);
    expect(result.confidence).toBe("medium");
  });

  it("combines labelled continuations with their unique base answer in source order", () => {
    const target = question();
    const base = answer({
      id: "10000000-0000-4000-8000-000000000004",
      printedLabel: "7",
      normalizedLabel: "7",
    });
    const continuation = answer({
      id: "10000000-0000-4000-8000-000000000005",
      printedLabel: "Q.7 continued",
      normalizedLabel: "7",
      transcription: "The circuit remains closed so the bulb continues to glow.",
    });

    const result = mapAnswers([target], [base, continuation]);

    expect(result.mappings[0]).toMatchObject({
      status: "answered",
      basis: "continuation",
      answerCandidateIds: [base.id, continuation.id],
    });
    expect(result.unmatchedCandidateIds).toEqual([]);
  });

  it("uses an unlabelled semantic match only when it is clearly better than alternatives", () => {
    const target = question();
    const strong = answer({
      id: "10000000-0000-4000-8000-000000000006",
      transcription: "A closed circuit allows electric current to flow and makes the bulb glow.",
    });
    const unrelated = answer({
      id: "10000000-0000-4000-8000-000000000007",
      transcription: "Water evaporates then condenses to make rain.",
    });

    const result = mapAnswers([target], [strong, unrelated]);

    expect(result.mappings[0]).toMatchObject({
      status: "answered",
      basis: "semantic",
      answerCandidateIds: [strong.id],
    });
    expect(result.unmatchedCandidateIds).toEqual([unrelated.id]);
  });

  it("makes close high-confidence semantic candidates reviewable instead of guessing", () => {
    const target = question();
    const one = answer({
      id: "10000000-0000-4000-8000-000000000008",
      transcription: "A closed circuit makes a bulb glow.",
    });
    const two = answer({
      id: "10000000-0000-4000-8000-000000000009",
      transcription: "A circuit makes the bulb glow.",
    });

    const result = mapAnswers([target], [one, two]);

    expect(result.mappings[0]).toMatchObject({
      status: "needs-review",
      basis: "none",
      confidence: "medium",
      answerCandidateIds: [one.id, two.id],
      conflictReason: "Ambiguous semantic match",
    });
    expect(result.conflicts).toHaveLength(1);
  });

  it("keeps user changes explicitly confirmed and can clear them", () => {
    const target = question();
    const candidate = answer();

    expect(assignAnswerMapping(target.id, [candidate.id])).toMatchObject({
      status: "answered",
      basis: "user-confirmed",
      confidence: "high",
      conflictReason: null,
    });
    expect(clearAnswerMapping(target.id)).toEqual({
      questionId: target.id,
      answerCandidateIds: [],
      status: "unanswered",
      basis: "user-confirmed",
      confidence: "high",
      conflictReason: null,
    });
  });
});
