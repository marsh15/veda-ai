import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { AnalyzePageRequest, AnalyzePageResult, Confidence, NormalizedRect } from "@/domain/schemas";
import { detectDocumentText, type OcrLine } from "@/server/providers/vision";
import { generateGeminiJson } from "@/server/providers/gemini";
import { ProviderError } from "@/server/providers/errors";

const VisualRectSchema = z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }).strict();
const ConfidenceOutputSchema = z.enum(["high", "medium", "low"]);

const QuestionItemSchema = z.object({
  printedLabel: z.string().min(1), number: z.string().min(1), part: z.string().min(1).nullable(), sharedStem: z.string().min(1).nullable(),
  text: z.string().min(1), effectiveText: z.string().min(1), maxMarks: z.number().positive().nullable(),
  lineIds: z.array(z.string()).max(40), visualRect: VisualRectSchema.optional(), confidence: ConfidenceOutputSchema, warnings: z.array(z.string().max(180)).max(8),
}).strict();

const AnswerItemSchema = z.object({
  printedLabel: z.string().min(1).nullable(), normalizedLabel: z.string().min(1).nullable(), transcription: z.string().min(1), visualDescription: z.string().min(1).nullable(),
  lineIds: z.array(z.string()).max(40), visualRect: VisualRectSchema.optional(), confidence: ConfidenceOutputSchema,
}).strict();

const QuestionExtractionSchema = z.object({ items: z.array(QuestionItemSchema).max(80) }).strict();
const AnswerExtractionSchema = z.object({ items: z.array(AnswerItemSchema).max(80) }).strict();
const VisualQuestionExtractionSchema = z.object({ items: z.array(QuestionItemSchema.extend({ visualRect: VisualRectSchema })).max(80) }).strict();
const VisualAnswerExtractionSchema = z.object({ items: z.array(AnswerItemSchema.extend({ visualRect: VisualRectSchema })).max(80) }).strict();

const QUESTION_JSON_SCHEMA = {
  type: "object", properties: { items: { type: "array", items: { type: "object", properties: {
    printedLabel: { type: "string" }, number: { type: "string" }, part: { type: ["string", "null"] }, sharedStem: { type: ["string", "null"] }, text: { type: "string" }, effectiveText: { type: "string" }, maxMarks: { type: ["number", "null"] }, lineIds: { type: "array", items: { type: "string" } }, visualRect: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } }, required: ["x", "y", "width", "height"] }, confidence: { type: "string", enum: ["high", "medium", "low"] }, warnings: { type: "array", items: { type: "string" } },
  }, required: ["printedLabel", "number", "part", "sharedStem", "text", "effectiveText", "maxMarks", "lineIds", "visualRect", "confidence", "warnings"] } } }, required: ["items"],
};

const ANSWER_JSON_SCHEMA = {
  type: "object", properties: { items: { type: "array", items: { type: "object", properties: {
    printedLabel: { type: ["string", "null"] }, normalizedLabel: { type: ["string", "null"] }, transcription: { type: "string" }, visualDescription: { type: ["string", "null"] }, lineIds: { type: "array", items: { type: "string" } }, visualRect: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } }, required: ["x", "y", "width", "height"] }, confidence: { type: "string", enum: ["high", "medium", "low"] },
  }, required: ["printedLabel", "normalizedLabel", "transcription", "visualDescription", "lineIds", "visualRect", "confidence"] } } }, required: ["items"],
};

function clamp(value: number) { return Math.min(1, Math.max(0, value)); }

const REGION_PADDING_SOURCE_PIXELS = 12;

function normalizeRect(rect: { x: number; y: number; width: number; height: number }, sourceWidth: number, sourceHeight: number, padding = REGION_PADDING_SOURCE_PIXELS): NormalizedRect | null {
  const x = clamp((rect.x - padding) / sourceWidth); const y = clamp((rect.y - padding) / sourceHeight);
  const right = clamp((rect.x + rect.width + padding) / sourceWidth); const bottom = clamp((rect.y + rect.height + padding) / sourceHeight);
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}

function unionLineRect(lineIds: string[], lines: OcrLine[], sourceWidth: number, sourceHeight: number): NormalizedRect | null {
  const selected = lineIds.flatMap((id) => lines.filter((line) => line.id === id));
  if (selected.length === 0) return null;
  const left = Math.min(...selected.map((line) => line.rect.x)); const top = Math.min(...selected.map((line) => line.rect.y));
  const right = Math.max(...selected.map((line) => line.rect.x + line.rect.width)); const bottom = Math.max(...selected.map((line) => line.rect.y + line.rect.height));
  return normalizeRect({ x: left, y: top, width: right - left, height: bottom - top }, sourceWidth, sourceHeight);
}

function visualRegion(rect: z.infer<typeof VisualRectSchema> | undefined, index: number, sourceWidth: number, sourceHeight: number) {
  const normalized = rect ? normalizeRect(rect, sourceWidth, sourceHeight) : null;
  if (normalized) return { rect: normalized, source: "gemini-visual" as const };
  const fallbackTop = Math.min(0.9, 0.06 + index * 0.095);
  return { rect: { x: 0.08, y: fallbackTop, width: 0.84, height: 0.07 }, source: "geometric-fallback" as const };
}

function compactOcr(lines: OcrLine[]) {
  return lines.slice(0, 180).map((line) => ({ id: line.id, text: line.text.slice(0, 300) }));
}

function questionPrompt(request: AnalyzePageRequest, lines: OcrLine[]) {
  return `Extract printed assessment questions from this page. Return only every clearly visible question or subpart. Use OCR line ids when possible; visualRect is in source-image pixels and is required when no OCR lines support an item. Do not invent marks or text.\nPage: ${request.pageIndex + 1}/${request.pageCount}.\nOCR lines: ${JSON.stringify(compactOcr(lines))}`;
}

function answerPrompt(request: AnalyzePageRequest, lines: OcrLine[]) {
  return `Extract distinct handwritten answer blocks from this page. Preserve readable transcription, identify labels only when written, and use OCR line ids when possible. visualRect is in source-image pixels and is required when no OCR lines support an item. Do not infer correctness or merge separate blocks.\nKnown question labels: ${JSON.stringify(request.questionIndex ?? [])}\nOCR lines: ${JSON.stringify(compactOcr(lines))}`;
}

function visualQuestionPrompt(request: AnalyzePageRequest) {
  return `Cloud OCR was unavailable for this assessment page. Inspect the supplied image directly and extract only clearly visible printed questions or subparts. Every item MUST include visualRect in source-image pixels { x, y, width, height }. Use an empty lineIds array. Do not invent marks or text.\nPage: ${request.pageIndex + 1}/${request.pageCount}.`;
}

function visualAnswerPrompt(request: AnalyzePageRequest) {
  return `Cloud OCR was unavailable for this handwritten answer page. Inspect the supplied image directly and extract only distinct, clearly visible answer blocks. Every item MUST include visualRect in source-image pixels { x, y, width, height }. Use an empty lineIds array. Preserve readable transcription, identify labels only when actually written, and do not infer correctness.\nKnown question labels: ${JSON.stringify(request.questionIndex ?? [])}`;
}

function resultConfidence(items: Array<{ confidence: Confidence }>): Confidence {
  if (items.some((item) => item.confidence === "low")) return "low";
  if (items.some((item) => item.confidence === "medium")) return "medium";
  return "high";
}

function providerWarning(message: string) {
  return `${message} Review every highlighted region before using it.`;
}

function isGeminiFailure(error: unknown) {
  return error instanceof ProviderError && error.code.startsWith("GEMINI_");
}

type Label = { printedLabel: string; number: string; part: string | null };

// A label must be explicit (Q/Question) or use unambiguous question syntax
// such as "11(a)", "11 a." or "11.". This intentionally ignores bare
// numbers in prose so the OCR fallback does not create speculative blocks.
function labelAtStart(text: string): Label | null {
  const prefixed = text.match(/^\s*(?:question|ques|q)\s*[.:]?\s*(\d{1,3})(?:\s*\(\s*([a-z])\s*\)|\s+([a-z])(?=\s|[).:]))?\b/i);
  const numbered = text.match(/^\s*(\d{1,3})(?:\s*\(\s*([a-z])\s*\)|\s+([a-z])\s*[).:]|\s*[).:])/i);
  const match = prefixed ?? numbered;
  if (!match) return null;
  const number = match[1];
  const part = (match[2] ?? match[3] ?? null)?.toLowerCase() ?? null;
  const prefix = prefixed ? "Q" : "";
  return { printedLabel: `${prefix}${number}${part ? `(${part})` : ""}`, number, part };
}

type OcrBlock = Label & { lines: OcrLine[]; text: string };

function labelledOcrBlocks(lines: OcrLine[]): OcrBlock[] {
  const starts = lines.flatMap((line, index) => {
    const label = labelAtStart(line.text);
    return label ? [{ index, label }] : [];
  });

  return starts.map(({ index, label }, blockIndex) => {
    const nextStart = starts[blockIndex + 1]?.index ?? lines.length;
    const blockLines = lines.slice(index, Math.min(nextStart, index + 40));
    return { ...label, lines: blockLines, text: blockLines.map((line) => line.text).join(" ").slice(0, 5_000).trim() };
  }).filter((block) => block.text.length > 0);
}

function fallbackRegion(block: OcrBlock, index: number, request: AnalyzePageRequest) {
  const lineRect = unionLineRect(block.lines.map((line) => line.id), block.lines, request.sourceWidth, request.sourceHeight);
  const fallback = visualRegion(undefined, index, request.sourceWidth, request.sourceHeight);
  return { rect: lineRect ?? fallback.rect, source: lineRect ? "vision-lines" as const : fallback.source };
}

function marksIn(text: string) {
  const match = text.match(/\b(\d{1,3})\s*marks?\b/i);
  return match ? Number(match[1]) : null;
}

/**
 * A safe, deterministic fallback for valid Vision OCR when Gemini cannot
 * produce schema-valid extraction. It creates blocks only at explicit labels;
 * no semantic grouping, completion, or answer quality inference is attempted.
 */
export function extractConservativeOcrBlocks(request: AnalyzePageRequest, lines: OcrLine[]): AnalyzePageResult {
  const blocks = labelledOcrBlocks(lines);
  const warnings = [providerWarning("Gemini structured extraction was unavailable, so VedaAI used conservative OCR label blocks.")];
  if (blocks.length === 0) warnings.push("No explicit OCR labels were found on this page; no speculative blocks were created.");

  if (request.kind === "questions") {
    const questions = blocks.map((block, index) => {
      const region = fallbackRegion(block, index, request);
      return {
        id: randomUUID(), ordinal: index + 1, printedLabel: block.printedLabel, number: block.number, part: block.part, sharedStem: null,
        text: block.text, effectiveText: block.text, maxMarks: marksIn(block.text),
        sourceRegions: [{ pageIndex: request.pageIndex, rect: region.rect, source: region.source, confidence: "low" as const }], confidence: "low" as const,
        warnings: ["OCR-only fallback; confirm the question text and region."],
      };
    });
    return { kind: request.kind, pageIndex: request.pageIndex, questions, answerCandidates: [], warnings, confidence: "low", mocked: false };
  }

  const answerCandidates = blocks.map((block, index) => {
    const region = fallbackRegion(block, index, request);
    return {
      id: randomUUID(), printedLabel: block.printedLabel, normalizedLabel: `${block.number}${block.part ?? ""}`,
      transcription: block.text, visualDescription: null,
      regions: [{ pageIndex: request.pageIndex, rect: region.rect, source: region.source, confidence: "low" as const }], confidence: "low" as const,
    };
  });
  return { kind: request.kind, pageIndex: request.pageIndex, questions: [], answerCandidates, warnings, confidence: "low", mocked: false };
}

async function analyzeGeminiVisualPage(request: AnalyzePageRequest, image: { bytes: Uint8Array; mimeType: string }, warnings: string[]): Promise<AnalyzePageResult> {
  if (request.kind === "questions") {
    const output = await generateGeminiJson({ prompt: visualQuestionPrompt(request), schema: QUESTION_JSON_SCHEMA, resultSchema: VisualQuestionExtractionSchema, image });
    const questions = output.items.map((item, index) => {
      const region = visualRegion(item.visualRect, index, request.sourceWidth, request.sourceHeight);
      return {
        id: randomUUID(), ordinal: index + 1, printedLabel: item.printedLabel, number: item.number, part: item.part, sharedStem: item.sharedStem, text: item.text, effectiveText: item.effectiveText, maxMarks: item.maxMarks,
        sourceRegions: [{ pageIndex: request.pageIndex, rect: region.rect, source: "gemini-visual" as const, confidence: item.confidence }], confidence: item.confidence,
        warnings: [...item.warnings, providerWarning("Cloud OCR was unavailable; this is a Gemini visual region.")],
      };
    });
    return { kind: request.kind, pageIndex: request.pageIndex, questions, answerCandidates: [], warnings, confidence: resultConfidence(questions), mocked: false };
  }

  const output = await generateGeminiJson({ prompt: visualAnswerPrompt(request), schema: ANSWER_JSON_SCHEMA, resultSchema: VisualAnswerExtractionSchema, image });
  const answerCandidates = output.items.map((item, index) => {
    const region = visualRegion(item.visualRect, index, request.sourceWidth, request.sourceHeight);
    return {
      id: randomUUID(), printedLabel: item.printedLabel, normalizedLabel: item.normalizedLabel, transcription: item.transcription, visualDescription: item.visualDescription,
      regions: [{ pageIndex: request.pageIndex, rect: region.rect, source: "gemini-visual" as const, confidence: item.confidence }], confidence: item.confidence,
    };
  });
  return { kind: request.kind, pageIndex: request.pageIndex, questions: [], answerCandidates, warnings, confidence: resultConfidence(answerCandidates), mocked: false };
}

/** Performs Vision OCR followed by Gemini structured extraction for one prepared image page. */
export async function analyzeLivePage(request: AnalyzePageRequest, image: { bytes: Uint8Array; mimeType: string }): Promise<AnalyzePageResult> {
  let lines: OcrLine[];
  try {
    lines = await detectDocumentText(image.bytes);
  } catch (error) {
    if (error instanceof ProviderError) {
      return analyzeGeminiVisualPage(request, image, [providerWarning("Cloud OCR was unavailable; VedaAI used Gemini visual extraction instead.")]);
    }
    throw error;
  }
  if (request.kind === "questions") {
    try {
      const output = await generateGeminiJson({ prompt: questionPrompt(request, lines), schema: QUESTION_JSON_SCHEMA, resultSchema: QuestionExtractionSchema, image });
      const questions = output.items.map((item, index) => {
        const lineRect = unionLineRect(item.lineIds, lines, request.sourceWidth, request.sourceHeight);
        const fallback = visualRegion(item.visualRect, index, request.sourceWidth, request.sourceHeight);
        return {
          id: randomUUID(), ordinal: index + 1, printedLabel: item.printedLabel, number: item.number, part: item.part, sharedStem: item.sharedStem, text: item.text, effectiveText: item.effectiveText, maxMarks: item.maxMarks,
          sourceRegions: [{ pageIndex: request.pageIndex, rect: lineRect ?? fallback.rect, source: lineRect ? "vision-lines" as const : fallback.source, confidence: item.confidence }], confidence: item.confidence,
          warnings: [...item.warnings, ...(lineRect ? [] : ["Region was not supported by OCR geometry; review the overlay."])],
        };
      });
      return { kind: request.kind, pageIndex: request.pageIndex, questions, answerCandidates: [], warnings: [], confidence: resultConfidence(questions), mocked: false };
    } catch (error) {
      if (isGeminiFailure(error)) return extractConservativeOcrBlocks(request, lines);
      throw error;
    }
  }
  try {
    const output = await generateGeminiJson({ prompt: answerPrompt(request, lines), schema: ANSWER_JSON_SCHEMA, resultSchema: AnswerExtractionSchema, image });
    const answerCandidates = output.items.map((item, index) => {
      const lineRect = unionLineRect(item.lineIds, lines, request.sourceWidth, request.sourceHeight);
      const fallback = visualRegion(item.visualRect, index, request.sourceWidth, request.sourceHeight);
      return {
        id: randomUUID(), printedLabel: item.printedLabel, normalizedLabel: item.normalizedLabel, transcription: item.transcription, visualDescription: item.visualDescription,
        regions: [{ pageIndex: request.pageIndex, rect: lineRect ?? fallback.rect, source: lineRect ? "vision-lines" as const : fallback.source, confidence: item.confidence }], confidence: item.confidence,
      };
    });
    return { kind: request.kind, pageIndex: request.pageIndex, questions: [], answerCandidates, warnings: [], confidence: resultConfidence(answerCandidates), mocked: false };
  } catch (error) {
    if (isGeminiFailure(error)) return extractConservativeOcrBlocks(request, lines);
    throw error;
  }
}
