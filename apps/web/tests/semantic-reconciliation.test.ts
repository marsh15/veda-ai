import { describe, expect, it, vi } from "vitest";

import { mapAnswers } from "@veda-ai/core/mapping";
import { sampleAnswerCandidates, sampleQuestions } from "@veda-ai/core/fixtures";
import type { AnswerCandidate, Question } from "@veda-ai/core/schemas";
import { mapWithSemanticReconciliation } from "@/server/providers/mapping";

const unlabelledAnswer = (id: string, transcription: string): AnswerCandidate => ({
  ...sampleAnswerCandidates[0],
  id,
  printedLabel: null,
  normalizedLabel: null,
  transcription,
});

describe("OpenAI semantic reconciliation", () => {
  it("reconciles a paraphrase only after explicit labels are resolved locally", async () => {
    const labelledQuestion = sampleQuestions[0];
    const paraphraseQuestion = sampleQuestions[3];
    const labelledAnswer = sampleAnswerCandidates[1];
    const paraphraseAnswer = unlabelledAnswer("10000000-0000-4000-8000-000000000201", "Acceleration is the rate at which velocity changes with time.");
    const reconcile = vi.fn(async (input) => {
      expect(input.questions).toEqual([paraphraseQuestion]);
      expect(input.answerCandidates).toEqual([paraphraseAnswer]);
      return [{ questionId: paraphraseQuestion.id, answerCandidateId: paraphraseAnswer.id, confidence: "high" as const }];
    });

    const result = await mapWithSemanticReconciliation([labelledQuestion, paraphraseQuestion], [labelledAnswer, paraphraseAnswer], reconcile);

    expect(reconcile).toHaveBeenCalledOnce();
    expect(result.mappings).toEqual([
      expect.objectContaining({ questionId: labelledQuestion.id, answerCandidateIds: [labelledAnswer.id], basis: "explicit-label", status: "answered" }),
      expect.objectContaining({ questionId: paraphraseQuestion.id, answerCandidateIds: [paraphraseAnswer.id], basis: "semantic", confidence: "high", status: "answered" }),
    ]);
  });

  it("keeps ambiguous or medium-confidence matches reviewable and leaves low-confidence suggestions unmatched", async () => {
    const target = sampleQuestions[3];
    const first = unlabelledAnswer("10000000-0000-4000-8000-000000000202", "Acceleration describes changing velocity over time.");
    const second = unlabelledAnswer("10000000-0000-4000-8000-000000000203", "Velocity changing every second is acceleration.");
    const low = unlabelledAnswer("10000000-0000-4000-8000-000000000204", "A sentence with uncertain relevance.");
    const reconcile = vi.fn(async () => [
      { questionId: target.id, answerCandidateId: first.id, confidence: "medium" as const },
      { questionId: target.id, answerCandidateId: second.id, confidence: "medium" as const },
      { questionId: target.id, answerCandidateId: low.id, confidence: "low" as const },
    ]);

    const result = await mapWithSemanticReconciliation([target], [first, second, low], reconcile);

    expect(result.mappings[0]).toMatchObject({
      status: "needs-review",
      basis: "semantic",
      confidence: "medium",
      answerCandidateIds: [first.id, second.id],
      conflictReason: "Ambiguous semantic match",
    });
    expect(result.unmatchedCandidateIds).toEqual([low.id]);
  });

  it("falls back to the deterministic mapper when the semantic provider fails", async () => {
    const target: Question = {
      ...sampleQuestions[0],
      id: "20000000-0000-4000-8000-000000000301",
      printedLabel: "Q.7",
      number: "7",
      text: "Explain how a closed circuit makes a bulb glow.",
      effectiveText: "Explain how a closed circuit makes a bulb glow.",
    };
    const candidate = unlabelledAnswer("10000000-0000-4000-8000-000000000301", "A closed circuit allows electric current to flow and makes the bulb glow.");
    const reconcile = vi.fn(async () => Promise.reject(new Error("provider unavailable")));

    const result = await mapWithSemanticReconciliation([target], [candidate], reconcile);

    expect(reconcile).toHaveBeenCalledOnce();
    expect(result).toEqual(mapAnswers([target], [candidate]));
    expect(result.mappings[0]).toMatchObject({ status: "answered", basis: "semantic", confidence: "high" });
  });
});
