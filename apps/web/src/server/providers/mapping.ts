import "server-only";

import { Buffer } from "node:buffer";
import { z } from "zod";

import {
  mapAnswers,
  mapAnswersWithSemanticMatches,
  unresolvedSemanticReconciliationInput,
  type SemanticMatch,
  type SemanticReconciliationInput,
} from "@veda-ai/core/mapping";
import type { AnswerCandidate, MappingResult, Question } from "@veda-ai/core/schemas";
import { ProviderError } from "@/server/providers/errors";
import { generateOpenAiJson } from "@/server/providers/openai";

const MAX_RECONCILIATION_QUESTIONS = 64;
const MAX_RECONCILIATION_ANSWERS = 128;
const MAX_RECONCILIATION_BYTES = 80_000;

const SemanticMatchSchema = z.object({
  questionId: z.uuid(),
  answerCandidateId: z.uuid(),
  confidence: z.enum(["high", "medium", "low"]),
}).strict();

const SemanticReconciliationOutputSchema = z.object({
  matches: z.array(SemanticMatchSchema).max(MAX_RECONCILIATION_ANSWERS),
}).strict();

const SEMANTIC_RECONCILIATION_JSON_SCHEMA = {
  type: "object",
  properties: {
    matches: {
      type: "array",
      items: {
        type: "object",
        properties: {
          questionId: { type: "string" },
          answerCandidateId: { type: "string" },
          confidence: { type: "string", enum: ["high", "medium", "low"] },
        },
        required: ["questionId", "answerCandidateId", "confidence"],
      },
    },
  },
  required: ["matches"],
};

function compactPayload(input: SemanticReconciliationInput) {
  return {
    questions: input.questions.map((question) => ({
      id: question.id,
      label: question.printedLabel,
      text: question.effectiveText.slice(0, 2_000),
    })),
    answers: input.answerCandidates.map((answer) => ({
      id: answer.id,
      transcription: answer.transcription.slice(0, 4_000),
      visualDescription: answer.visualDescription?.slice(0, 800) ?? null,
    })),
  };
}

function validateReconciliationInput(input: SemanticReconciliationInput) {
  if (input.questions.length > MAX_RECONCILIATION_QUESTIONS || input.answerCandidates.length > MAX_RECONCILIATION_ANSWERS) {
    throw new ProviderError("MAPPING_INPUT_TOO_LARGE", false);
  }
  if (Buffer.byteLength(JSON.stringify(compactPayload(input)), "utf8") > MAX_RECONCILIATION_BYTES) {
    throw new ProviderError("MAPPING_INPUT_TOO_LARGE", false);
  }
}

/**
 * Reconciles only unlabelled, otherwise-unclaimed items. Labels and labelled
 * continuations are resolved locally before this function is ever called.
 */
export async function reconcileUnresolvedWithOpenAi(input: SemanticReconciliationInput): Promise<SemanticMatch[]> {
  validateReconciliationInput(input);
  if (input.questions.length === 0 || input.answerCandidates.length === 0) return [];

  const output = await generateOpenAiJson({
    prompt: `Match only the unresolved assessment questions and unlabelled answer candidates below. Do not infer or alter printed labels; they were resolved separately. Return a candidate only when it answers a supplied question. A candidate may not be automatically assigned to more than one question. Use high only for a clear, unique semantic match; medium for a plausible match requiring teacher review; low for a weak possibility. When choices are ambiguous, return each plausible pair with medium confidence. Do not include IDs outside this payload.\n${JSON.stringify(compactPayload(input))}`,
    schema: SEMANTIC_RECONCILIATION_JSON_SCHEMA,
    resultSchema: SemanticReconciliationOutputSchema,
    maxOutputTokens: 4_096,
  });

  return output.matches;
}

export type SemanticReconciler = (input: SemanticReconciliationInput) => Promise<SemanticMatch[]>;

/**
 * Live mapping is fail-open to the deterministic mapper: a provider outage
 * cannot block a teacher from reviewing or manually assigning answers.
 */
export async function mapWithSemanticReconciliation(
  questions: Question[],
  answerCandidates: AnswerCandidate[],
  reconcile: SemanticReconciler = reconcileUnresolvedWithOpenAi,
): Promise<MappingResult> {
  const input = unresolvedSemanticReconciliationInput(questions, answerCandidates);
  if (input.questions.length === 0 || input.answerCandidates.length === 0) {
    return mapAnswersWithSemanticMatches(questions, answerCandidates, []);
  }

  try {
    return mapAnswersWithSemanticMatches(questions, answerCandidates, await reconcile(input));
  } catch {
    return mapAnswers(questions, answerCandidates);
  }
}
