import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { AnalyzePageRequest, AnalyzePageResult, NormalizedRect } from "@/domain/schemas";
import { detectDocumentText, type OcrLine } from "@/server/providers/vision";
import { generateGeminiJson } from "@/server/providers/gemini";

const VisualRectSchema = z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }).strict();
const ConfidenceOutputSchema = z.enum(["high", "medium", "low"]);

const QuestionExtractionSchema = z.object({
  items: z.array(z.object({
    printedLabel: z.string().min(1), number: z.string().min(1), part: z.string().min(1).nullable(), sharedStem: z.string().min(1).nullable(),
    text: z.string().min(1), effectiveText: z.string().min(1), maxMarks: z.number().positive().nullable(),
    lineIds: z.array(z.string()).max(40), visualRect: VisualRectSchema.optional(), confidence: ConfidenceOutputSchema, warnings: z.array(z.string().max(180)).max(8),
  }).strict()).max(80),
}).strict();

const AnswerExtractionSchema = z.object({
  items: z.array(z.object({
    printedLabel: z.string().min(1).nullable(), normalizedLabel: z.string().min(1).nullable(), transcription: z.string().min(1), visualDescription: z.string().min(1).nullable(),
    lineIds: z.array(z.string()).max(40), visualRect: VisualRectSchema.optional(), confidence: ConfidenceOutputSchema,
  }).strict()).max(80),
}).strict();

const QUESTION_JSON_SCHEMA = {
  type: "object", properties: { items: { type: "array", items: { type: "object", properties: {
    printedLabel: { type: "string" }, number: { type: "string" }, part: { type: ["string", "null"] }, sharedStem: { type: ["string", "null"] }, text: { type: "string" }, effectiveText: { type: "string" }, maxMarks: { type: ["number", "null"] }, lineIds: { type: "array", items: { type: "string" } }, visualRect: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } }, required: ["x", "y", "width", "height"] }, confidence: { type: "string", enum: ["high", "medium", "low"] }, warnings: { type: "array", items: { type: "string" } },
  }, required: ["printedLabel", "number", "part", "sharedStem", "text", "effectiveText", "maxMarks", "lineIds", "confidence", "warnings"] } } }, required: ["items"],
};

const ANSWER_JSON_SCHEMA = {
  type: "object", properties: { items: { type: "array", items: { type: "object", properties: {
    printedLabel: { type: ["string", "null"] }, normalizedLabel: { type: ["string", "null"] }, transcription: { type: "string" }, visualDescription: { type: ["string", "null"] }, lineIds: { type: "array", items: { type: "string" } }, visualRect: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } }, required: ["x", "y", "width", "height"] }, confidence: { type: "string", enum: ["high", "medium", "low"] },
  }, required: ["printedLabel", "normalizedLabel", "transcription", "visualDescription", "lineIds", "confidence"] } } }, required: ["items"],
};

function clamp(value: number) { return Math.min(1, Math.max(0, value)); }

function normalizeRect(rect: { x: number; y: number; width: number; height: number }, sourceWidth: number, sourceHeight: number): NormalizedRect | null {
  const x = clamp(rect.x / sourceWidth); const y = clamp(rect.y / sourceHeight);
  const right = clamp((rect.x + rect.width) / sourceWidth); const bottom = clamp((rect.y + rect.height) / sourceHeight);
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

/** Performs Vision OCR followed by Gemini structured extraction for one prepared image page. */
export async function analyzeLivePage(request: AnalyzePageRequest, image: { bytes: Uint8Array; mimeType: string }): Promise<AnalyzePageResult> {
  const lines = await detectDocumentText(image.bytes);
  if (request.kind === "questions") {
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
    return { kind: request.kind, pageIndex: request.pageIndex, questions, answerCandidates: [], warnings: [], confidence: questions.some((question) => question.confidence === "low") ? "low" : "medium", mocked: false };
  }
  const output = await generateGeminiJson({ prompt: answerPrompt(request, lines), schema: ANSWER_JSON_SCHEMA, resultSchema: AnswerExtractionSchema, image });
  const answerCandidates = output.items.map((item, index) => {
    const lineRect = unionLineRect(item.lineIds, lines, request.sourceWidth, request.sourceHeight);
    const fallback = visualRegion(item.visualRect, index, request.sourceWidth, request.sourceHeight);
    return {
      id: randomUUID(), printedLabel: item.printedLabel, normalizedLabel: item.normalizedLabel, transcription: item.transcription, visualDescription: item.visualDescription,
      regions: [{ pageIndex: request.pageIndex, rect: lineRect ?? fallback.rect, source: lineRect ? "vision-lines" as const : fallback.source, confidence: item.confidence }], confidence: item.confidence,
    };
  });
  return { kind: request.kind, pageIndex: request.pageIndex, questions: [], answerCandidates, warnings: [], confidence: answerCandidates.some((answer) => answer.confidence === "low") ? "low" : "medium", mocked: false };
}
