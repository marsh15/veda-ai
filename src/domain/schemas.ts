import { z } from "zod";

/** Coordinates always use a top-left origin and normalized [0, 1] values. */
export const ConfidenceSchema = z.enum(["high", "medium", "low"]);

export const NormalizedPointSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
  })
  .strict();

export const NormalizedRectSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().positive().max(1),
    height: z.number().positive().max(1),
  })
  .strict()
  .superRefine((rect, context) => {
    if (rect.x + rect.width > 1) {
      context.addIssue({ code: "custom", message: "rect must fit within normalized page width", path: ["width"] });
    }
    if (rect.y + rect.height > 1) {
      context.addIssue({ code: "custom", message: "rect must fit within normalized page height", path: ["height"] });
    }
  });

export const NormalizedRegionSchema = z
  .object({
    pageIndex: z.number().int().min(0),
    rect: NormalizedRectSchema,
    polygon: z.array(NormalizedPointSchema).min(3).max(64).optional(),
    source: z.enum(["vision-lines", "gemini-visual", "geometric-fallback"]),
    confidence: ConfidenceSchema,
  })
  .strict();

export const QuestionSchema = z
  .object({
    id: z.uuid(),
    ordinal: z.number().int().positive(),
    printedLabel: z.string().min(1).max(120),
    number: z.string().min(1),
    part: z.string().min(1).nullable(),
    sharedStem: z.string().min(1).nullable(),
    text: z.string().min(1).max(5000),
    effectiveText: z.string().min(1).max(5000),
    maxMarks: z.number().positive().nullable(),
    sourceRegions: z.array(NormalizedRegionSchema).max(50),
    confidence: ConfidenceSchema,
    warnings: z.array(z.string().max(300)).max(20),
  })
  .strict();

export const AnswerCandidateSchema = z
  .object({
    id: z.uuid(),
    printedLabel: z.string().min(1).max(120).nullable(),
    normalizedLabel: z.string().min(1).max(120).nullable(),
    transcription: z.string().min(1).max(20000),
    visualDescription: z.string().min(1).max(2000).nullable(),
    regions: z.array(NormalizedRegionSchema).min(1).max(100),
    confidence: ConfidenceSchema,
  })
  .strict();

export const AnswerMappingSchema = z
  .object({
    questionId: z.uuid(),
    answerCandidateIds: z.array(z.uuid()),
    status: z.enum(["answered", "unanswered", "needs-review"]),
    basis: z.enum(["explicit-label", "semantic", "continuation", "user-confirmed", "none"]),
    confidence: ConfidenceSchema,
    conflictReason: z.string().min(1).max(500).nullable(),
  })
  .strict()
  .superRefine((mapping, context) => {
    if (mapping.status === "unanswered" && mapping.answerCandidateIds.length !== 0) {
      context.addIssue({ code: "custom", message: "unanswered mappings cannot contain answers", path: ["answerCandidateIds"] });
    }
    if (mapping.status === "answered" && mapping.answerCandidateIds.length === 0) {
      context.addIssue({ code: "custom", message: "answered mappings require an answer", path: ["answerCandidateIds"] });
    }
  });

export const GradeSchema = z
  .object({
    questionId: z.uuid(),
    status: z.enum(["graded", "unanswered", "unavailable"]),
    score: z.number().min(0).nullable(),
    maxScore: z.number().positive().nullable(),
    verdict: z.enum(["correct", "partial", "incorrect", "not-gradable"]),
    feedback: z.string().min(1).nullable(),
    confidence: ConfidenceSchema,
    assumptions: z.array(z.string()),
  })
  .strict()
  .superRefine((grade, context) => {
    if (grade.score !== null && grade.maxScore !== null && grade.score > grade.maxScore) {
      context.addIssue({ code: "custom", message: "score cannot exceed maxScore", path: ["score"] });
    }
  });

export const MappingRequestSchema = z
  .object({
    questions: z.array(QuestionSchema).min(1).max(400),
    answerCandidates: z.array(AnswerCandidateSchema).max(1000),
  })
  .strict();

export const MappingResultSchema = z
  .object({
    mappings: z.array(AnswerMappingSchema),
    unansweredQuestionIds: z.array(z.uuid()),
    unmatchedCandidateIds: z.array(z.uuid()),
    conflicts: z.array(z.string()),
    confidence: ConfidenceSchema,
  })
  .strict();

export const GradeRequestSchema = z
  .object({
    questions: z.array(QuestionSchema).min(1).max(400),
    answerCandidates: z.array(AnswerCandidateSchema).max(1000),
    mappings: z.array(AnswerMappingSchema).max(400),
  })
  .strict();

export const GradeSummarySchema = z
  .object({
    grades: z.array(GradeSchema),
    totalScore: z.number().min(0).nullable(),
    totalMaxScore: z.number().positive().nullable(),
    summary: z.string().min(1),
    provisional: z.literal(true),
  })
  .strict();

export const AnalyzePageRequestSchema = z
  .object({
    kind: z.enum(["questions", "answers"]),
    pageIndex: z.number().int().min(0),
    pageCount: z.number().int().positive().max(20),
    sourceWidth: z.number().int().positive(),
    sourceHeight: z.number().int().positive(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/i, "sha256 must be a SHA-256 hash"),
    /** A compact index of already-extracted questions, used while reading answer pages. */
    questionIndex: z.array(z.object({ id: z.uuid(), printedLabel: z.string().min(1).max(120) }).strict()).max(400).optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.pageIndex >= input.pageCount) {
      context.addIssue({ code: "custom", message: "pageIndex must be lower than pageCount", path: ["pageIndex"] });
    }
  });

export const AnalyzePageResultSchema = z
  .object({
    kind: z.enum(["questions", "answers"]),
    pageIndex: z.number().int().min(0),
    questions: z.array(QuestionSchema),
    answerCandidates: z.array(AnswerCandidateSchema),
    warnings: z.array(z.string().max(500)).max(50),
    confidence: ConfidenceSchema,
    /** True only when ANALYSIS_MODE=fixture is explicitly selected. */
    mocked: z.boolean(),
  })
  .strict();

export const ApiErrorSchema = z
  .object({
    requestId: z.uuid(),
    stage: z.enum(["validation", "analysis", "mapping", "grading", "internal"]),
    code: z.string().min(1),
    message: z.string().min(1),
    retriable: z.boolean(),
  })
  .strict();

export const HealthResponseSchema = z
  .object({
    status: z.enum(["ready", "unavailable"]),
    mode: z.enum(["fixture", "live", "unavailable"]),
    providers: z
      .object({
        visionConfigured: z.boolean(),
        geminiConfigured: z.boolean(),
        model: z.string().min(1),
      })
      .strict(),
  })
  .strict();

export type Confidence = z.infer<typeof ConfidenceSchema>;
export type NormalizedRect = z.infer<typeof NormalizedRectSchema>;
export type NormalizedRegion = z.infer<typeof NormalizedRegionSchema>;
export type Question = z.infer<typeof QuestionSchema>;
export type AnswerCandidate = z.infer<typeof AnswerCandidateSchema>;
export type AnswerMapping = z.infer<typeof AnswerMappingSchema>;
export type Grade = z.infer<typeof GradeSchema>;
export type MappingRequest = z.infer<typeof MappingRequestSchema>;
export type MappingResult = z.infer<typeof MappingResultSchema>;
export type GradeRequest = z.infer<typeof GradeRequestSchema>;
export type GradeSummary = z.infer<typeof GradeSummarySchema>;
export type AnalyzePageRequest = z.infer<typeof AnalyzePageRequestSchema>;
export type AnalyzePageResult = z.infer<typeof AnalyzePageResultSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
