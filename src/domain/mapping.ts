import type { AnswerCandidate, AnswerMapping, Confidence, MappingResult, Question } from "@/domain/schemas";

const CONTINUATION_PATTERN = /\b(?:continued|continuation|cont\.?)(?:\b|$)/i;
const STOP_WORDS = new Set(["a", "an", "and", "answer", "calculate", "describe", "explain", "find", "for", "of", "the", "to", "what"]);

/** Makes common handwritten labels comparable: Q.1, (1), 11(a), and 11 a. */
export function normalizeAnswerLabel(label: string | null): string | null {
  if (!label) return null;

  const normalized = label
    .toLowerCase()
    .replace(/\b(?:question|ques)\b/g, "")
    .replace(/\bq\s*/g, "")
    .replace(CONTINUATION_PATTERN, "")
    .replace(/[^a-z0-9]/g, "");

  return normalized || null;
}

function questionLabel(question: Question): string {
  return normalizeAnswerLabel(question.printedLabel) ?? `${question.number}${question.part ?? ""}`.toLowerCase();
}

function candidateLabel(candidate: AnswerCandidate): string | null {
  return candidate.normalizedLabel ?? normalizeAnswerLabel(candidate.printedLabel);
}

function isContinuation(candidate: AnswerCandidate): boolean {
  return CONTINUATION_PATTERN.test(candidate.printedLabel ?? "") || CONTINUATION_PATTERN.test(candidate.transcription);
}

function contentTerms(value: string): Set<string> {
  return new Set(
    value
      .toLowerCase()
      .match(/[a-z0-9]{3,}/g)
      ?.filter((word) => !STOP_WORDS.has(word)) ?? [],
  );
}

function semanticScore(question: Question, candidate: AnswerCandidate): number {
  const questionTerms = contentTerms(question.effectiveText);
  const candidateTerms = contentTerms(`${candidate.transcription} ${candidate.visualDescription ?? ""}`);
  if (questionTerms.size === 0 || candidateTerms.size === 0) return 0;

  let shared = 0;
  for (const word of questionTerms) if (candidateTerms.has(word)) shared += 1;
  return shared / Math.min(questionTerms.size, candidateTerms.size);
}

function buildMapping(
  questionId: string,
  answerCandidateIds: string[],
  status: AnswerMapping["status"],
  basis: AnswerMapping["basis"],
  confidence: Confidence,
  conflictReason: string | null,
): AnswerMapping {
  return { questionId, answerCandidateIds, status, basis, confidence, conflictReason };
}

export type SemanticMatch = {
  questionId: string;
  answerCandidateId: string;
  confidence: Confidence;
};

export type SemanticReconciliationInput = {
  questions: Question[];
  answerCandidates: AnswerCandidate[];
};

type MappingState = {
  claimed: Set<string>;
  conflicts: string[];
  mappings: Map<string, AnswerMapping>;
};

function beginMapping(questions: Question[], answerCandidates: AnswerCandidate[]): MappingState {
  const byQuestionLabel = new Map<string, Question[]>();
  const byCandidateLabel = new Map<string, AnswerCandidate[]>();
  const claimed = new Set<string>();
  const mappings = new Map<string, AnswerMapping>();
  const conflicts: string[] = [];

  for (const question of questions) {
    const label = questionLabel(question);
    byQuestionLabel.set(label, [...(byQuestionLabel.get(label) ?? []), question]);
  }
  for (const candidate of answerCandidates) {
    const label = candidateLabel(candidate);
    if (label) byCandidateLabel.set(label, [...(byCandidateLabel.get(label) ?? []), candidate]);
  }

  for (const question of questions) {
    const label = questionLabel(question);
    const matchingCandidates = byCandidateLabel.get(label) ?? [];
    const questionsWithLabel = byQuestionLabel.get(label) ?? [];
    if (questionsWithLabel.length !== 1 || matchingCandidates.length === 0) continue;

    const baseCandidates = matchingCandidates.filter((candidate) => !isContinuation(candidate));
    const continuations = matchingCandidates.filter(isContinuation);
    if (baseCandidates.length === 1) {
      const all = [...baseCandidates, ...continuations];
      all.forEach((candidate) => claimed.add(candidate.id));
      mappings.set(
        question.id,
        buildMapping(
          question.id,
          all.map((candidate) => candidate.id),
          "answered",
          continuations.length ? "continuation" : "explicit-label",
          "high",
          null,
        ),
      );
    } else {
      conflicts.push(`Multiple answers use explicit label ${question.printedLabel}.`);
      mappings.set(
        question.id,
        buildMapping(
          question.id,
          [...baseCandidates, ...continuations].map((candidate) => candidate.id),
          "needs-review",
          "none",
          "low",
          `Duplicate explicit label ${question.printedLabel}`,
        ),
      );
      baseCandidates.forEach((candidate) => claimed.add(candidate.id));
      continuations.forEach((candidate) => claimed.add(candidate.id));
    }
  }

  return { claimed, conflicts, mappings };
}

function finishMapping(state: MappingState, questions: Question[], answerCandidates: AnswerCandidate[]): MappingResult {
  for (const question of questions) {
    if (!state.mappings.has(question.id)) {
      state.mappings.set(question.id, buildMapping(question.id, [], "unanswered", "none", "high", null));
    }
  }

  const orderedMappings = questions.map((question) => state.mappings.get(question.id) as AnswerMapping);
  const unansweredQuestionIds = orderedMappings.filter((mapping) => mapping.status === "unanswered").map((mapping) => mapping.questionId);
  const unmatchedCandidateIds = answerCandidates.filter((candidate) => !state.claimed.has(candidate.id)).map((candidate) => candidate.id);
  const hasReview = orderedMappings.some((mapping) => mapping.status === "needs-review" || mapping.confidence !== "high");
  const confidence: Confidence = state.conflicts.length > 0 || hasReview || unmatchedCandidateIds.length || unansweredQuestionIds.length ? "medium" : "high";

  return { mappings: orderedMappings, unansweredQuestionIds, unmatchedCandidateIds, conflicts: state.conflicts, confidence };
}

/**
 * Returns only items which lack an explicit label or labelled continuation.
 * This is the sole input allowed to the live semantic provider.
 */
export function unresolvedSemanticReconciliationInput(questions: Question[], answerCandidates: AnswerCandidate[]): SemanticReconciliationInput {
  const state = beginMapping(questions, answerCandidates);
  return {
    questions: questions.filter((question) => !state.mappings.has(question.id)),
    answerCandidates: answerCandidates.filter((candidate) => !state.claimed.has(candidate.id) && candidateLabel(candidate) === null),
  };
}

/**
 * Applies provider results after the authoritative label/continuation pass.
 * Invalid, low-confidence, duplicate, or conflicting provider suggestions are
 * never promoted to an automatic answer mapping.
 */
export function mapAnswersWithSemanticMatches(questions: Question[], answerCandidates: AnswerCandidate[], semanticMatches: SemanticMatch[]): MappingResult {
  const state = beginMapping(questions, answerCandidates);
  const unresolved = unresolvedSemanticReconciliationInput(questions, answerCandidates);
  const unresolvedQuestionIds = new Set(unresolved.questions.map((question) => question.id));
  const unresolvedCandidateIds = new Set(unresolved.answerCandidates.map((candidate) => candidate.id));

  const seenMatchPairs = new Set<string>();
  const viableMatches = semanticMatches.filter((match) => {
    const isViable = match.confidence !== "low"
      && unresolvedQuestionIds.has(match.questionId)
      && unresolvedCandidateIds.has(match.answerCandidateId);
    const key = `${match.questionId}:${match.answerCandidateId}`;
    if (!isViable || seenMatchPairs.has(key)) return false;
    seenMatchPairs.add(key);
    return true;
  });
  const lowConfidenceQuestionIds = new Set(
    semanticMatches
      .filter((match) => match.confidence === "low" && unresolvedQuestionIds.has(match.questionId) && unresolvedCandidateIds.has(match.answerCandidateId))
      .map((match) => match.questionId),
  );
  const candidatesByQuestion = new Map<string, SemanticMatch[]>();
  const questionsByCandidate = new Map<string, SemanticMatch[]>();
  for (const match of viableMatches) {
    candidatesByQuestion.set(match.questionId, [...(candidatesByQuestion.get(match.questionId) ?? []), match]);
    questionsByCandidate.set(match.answerCandidateId, [...(questionsByCandidate.get(match.answerCandidateId) ?? []), match]);
  }

  for (const question of unresolved.questions) {
    const uniqueMatches = candidatesByQuestion.get(question.id) ?? [];
    const hasAmbiguousCandidate = uniqueMatches.some((match) => (questionsByCandidate.get(match.answerCandidateId)?.length ?? 0) > 1);

    if (uniqueMatches.length > 1 || hasAmbiguousCandidate) {
      const ids = uniqueMatches.map((match) => match.answerCandidateId);
      ids.forEach((id) => state.claimed.add(id));
      state.conflicts.push(`More than one semantic answer could match ${question.printedLabel}.`);
      state.mappings.set(question.id, buildMapping(question.id, ids, "needs-review", "semantic", "medium", "Ambiguous semantic match"));
      continue;
    }

    const match = uniqueMatches[0];
    if (!match) {
      if (lowConfidenceQuestionIds.has(question.id)) {
        state.mappings.set(question.id, buildMapping(question.id, [], "unanswered", "none", "low", null));
      }
      continue;
    }

    state.claimed.add(match.answerCandidateId);
    if (match.confidence === "high") {
      state.mappings.set(question.id, buildMapping(question.id, [match.answerCandidateId], "answered", "semantic", "high", null));
    } else {
      state.mappings.set(question.id, buildMapping(question.id, [match.answerCandidateId], "needs-review", "semantic", "medium", "Semantic association requires review"));
    }
  }

  return finishMapping(state, questions, answerCandidates);
}

/**
 * Applies the product's deterministic precedence without provider calls:
 * unique labels, labelled continuations, high confidence semantic match,
 * then a visible review/unmatched result. It never replaces a label match.
 */
export function mapAnswers(questions: Question[], answerCandidates: AnswerCandidate[]): MappingResult {
  const state = beginMapping(questions, answerCandidates);

  for (const question of questions) {
    if (state.mappings.has(question.id)) continue;

    const scored = answerCandidates
      .filter((candidate) => !state.claimed.has(candidate.id) && candidateLabel(candidate) === null)
      .map((candidate) => ({ candidate, score: semanticScore(question, candidate) }))
      .filter(({ score }) => score >= 0.6)
      .sort((left, right) => right.score - left.score);

    if (scored.length === 1 || (scored.length > 1 && scored[0].score - scored[1].score >= 0.15)) {
      const match = scored[0];
      state.claimed.add(match.candidate.id);
      state.mappings.set(question.id, buildMapping(question.id, [match.candidate.id], "answered", "semantic", "high", null));
      continue;
    }

    if (scored.length > 1) {
      const ids = scored.map(({ candidate }) => candidate.id);
      ids.forEach((id) => state.claimed.add(id));
      state.conflicts.push(`More than one high-confidence semantic answer could match ${question.printedLabel}.`);
      state.mappings.set(
        question.id,
        buildMapping(question.id, ids, "needs-review", "none", "medium", "Ambiguous semantic match"),
      );
      continue;
    }
  }

  return finishMapping(state, questions, answerCandidates);
}

export function assignAnswerMapping(questionId: string, candidateIds: string[]): AnswerMapping {
  return buildMapping(questionId, candidateIds, candidateIds.length ? "answered" : "unanswered", "user-confirmed", "high", null);
}

export function clearAnswerMapping(questionId: string): AnswerMapping {
  return buildMapping(questionId, [], "unanswered", "user-confirmed", "high", null);
}
