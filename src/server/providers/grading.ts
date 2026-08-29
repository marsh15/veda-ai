import "server-only";

import { z } from "zod";

import type { Grade, GradeRequest, GradeSummary } from "@/domain/schemas";
import { generateGeminiJson } from "@/server/providers/gemini";

const GradeItemSchema = z.object({
  questionId: z.string().uuid(),
  status: z.enum(["graded", "unanswered", "unavailable"]),
  score: z.number().min(0).nullable(),
  verdict: z.enum(["correct", "partial", "incorrect", "not-gradable"]),
  feedback: z.string().min(1).nullable(),
  confidence: z.enum(["high", "medium", "low"]),
  assumptions: z.array(z.string().min(1)).max(8),
}).strict();

const GradingOutputSchema = z.object({ grades: z.array(GradeItemSchema).max(200), summary: z.string().min(1).max(600) }).strict();

const GRADING_JSON_SCHEMA = {
  type: "object", properties: {
    grades: { type: "array", items: { type: "object", properties: {
      questionId: { type: "string" }, status: { type: "string", enum: ["graded", "unanswered", "unavailable"] }, score: { type: ["number", "null"] }, verdict: { type: "string", enum: ["correct", "partial", "incorrect", "not-gradable"] }, feedback: { type: ["string", "null"] }, confidence: { type: "string", enum: ["high", "medium", "low"] }, assumptions: { type: "array", items: { type: "string" } },
    }, required: ["questionId", "status", "score", "verdict", "feedback", "confidence", "assumptions"] } },
    summary: { type: "string" },
  }, required: ["grades", "summary"],
};

function questionPayload(request: GradeRequest) {
  return request.questions.map((question) => {
    const mapping = request.mappings.find((item) => item.questionId === question.id);
    const answerText = (mapping?.answerCandidateIds ?? []).flatMap((id) => request.answerCandidates.filter((answer) => answer.id === id).map((answer) => answer.transcription)).join("\n");
    return { id: question.id, question: question.effectiveText, maxMarks: question.maxMarks, mappingStatus: mapping?.status ?? "unanswered", answer: answerText.slice(0, 8_000) };
  });
}

function unavailableGrade(questionId: string, maxScore: number | null, feedback: string): Grade {
  return { questionId, status: "unavailable", score: null, maxScore, verdict: "not-gradable", feedback, confidence: "low", assumptions: [] };
}

/** A provider failure must never disrupt completed answer mapping. */
export function unavailableGradeSummary(request: GradeRequest, feedback = "AI feedback is temporarily unavailable. Mapping remains available."): GradeSummary {
  return {
    grades: request.questions.map((question) => unavailableGrade(question.id, question.maxMarks, feedback)),
    totalScore: null, totalMaxScore: null, summary: feedback, provisional: true,
  };
}

/** Uses Gemini only for explicitly provisional feedback; it has no answer key or rubric. */
export async function gradeWithGemini(request: GradeRequest): Promise<GradeSummary> {
  const output = await generateGeminiJson({
    prompt: `Give strictly provisional assessment feedback. No marking scheme or answer key was supplied: do not assert factual correctness. Grade only completeness, relevance, and clarity; when that cannot be judged, use unavailable or not-gradable. Never exceed maxMarks. Return one grade for every question id.\nAssessment: ${JSON.stringify(questionPayload(request))}`,
    schema: GRADING_JSON_SCHEMA,
    resultSchema: GradingOutputSchema,
    maxOutputTokens: 4_096,
  });
  const byId = new Map(output.grades.map((grade) => [grade.questionId, grade]));
  const grades: Grade[] = request.questions.map((question) => {
    const grade = byId.get(question.id);
    if (!grade) return unavailableGrade(question.id, question.maxMarks, "The model did not return feedback for this question.");
    const hasMappableAnswer = request.mappings.find((mapping) => mapping.questionId === question.id)?.status === "answered";
    if (!hasMappableAnswer) return { questionId: question.id, status: "unanswered", score: 0, maxScore: question.maxMarks, verdict: "not-gradable", feedback: "No mapped answer is available for provisional feedback.", confidence: "high", assumptions: [] };
    if (grade.score !== null && question.maxMarks === null) return unavailableGrade(question.id, null, "The paper does not provide a maximum mark.");
    if (grade.score !== null && question.maxMarks !== null && grade.score > question.maxMarks) return unavailableGrade(question.id, question.maxMarks, "Provider output exceeded the maximum mark and was rejected.");
    return { ...grade, maxScore: question.maxMarks };
  });
  const numerical = grades.filter((grade) => grade.score !== null && grade.maxScore !== null);
  const totalScore = numerical.length ? numerical.reduce((sum, grade) => sum + (grade.score ?? 0), 0) : null;
  const totalMaxScore = numerical.length ? numerical.reduce((sum, grade) => sum + (grade.maxScore ?? 0), 0) : null;
  return { grades, totalScore, totalMaxScore, summary: output.summary, provisional: true };
}
