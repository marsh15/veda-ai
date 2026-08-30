import "server-only";

import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { AnalyzePageRequest, AnalyzePageResult, Confidence, NormalizedRect } from "@veda-ai/core/schemas";
import { generateOpenAiJson } from "@/server/providers/openai";

const VisualRectSchema = z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }).strict();
const ConfidenceOutputSchema = z.enum(["high", "medium", "low"]);
const QuestionItemSchema = z.object({
  printedLabel: z.string().min(1), number: z.string().min(1), part: z.string().min(1).nullable(), sharedStem: z.string().min(1).nullable(),
  text: z.string().min(1), effectiveText: z.string().min(1), maxMarks: z.number().positive().nullable(),
  visualRect: VisualRectSchema, confidence: ConfidenceOutputSchema, warnings: z.array(z.string().max(180)).max(8),
}).strict();
const AnswerItemSchema = z.object({
  printedLabel: z.string().min(1).nullable(), normalizedLabel: z.string().min(1).nullable(), transcription: z.string().min(1), visualDescription: z.string().min(1).nullable(),
  visualRect: VisualRectSchema, confidence: ConfidenceOutputSchema,
}).strict();
const QuestionExtractionSchema = z.object({ items: z.array(QuestionItemSchema).max(80) }).strict();
const AnswerExtractionSchema = z.object({ items: z.array(AnswerItemSchema).max(80) }).strict();

const QUESTION_JSON_SCHEMA = { type: "object", properties: { items: { type: "array", items: { type: "object", properties: {
  printedLabel: { type: "string" }, number: { type: "string" }, part: { type: ["string", "null"] }, sharedStem: { type: ["string", "null"] }, text: { type: "string" }, effectiveText: { type: "string" }, maxMarks: { type: ["number", "null"] }, visualRect: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } }, required: ["x", "y", "width", "height"] }, confidence: { type: "string", enum: ["high", "medium", "low"] }, warnings: { type: "array", items: { type: "string" } },
}, required: ["printedLabel", "number", "part", "sharedStem", "text", "effectiveText", "maxMarks", "visualRect", "confidence", "warnings"] } } }, required: ["items"] };
const ANSWER_JSON_SCHEMA = { type: "object", properties: { items: { type: "array", items: { type: "object", properties: {
  printedLabel: { type: ["string", "null"] }, normalizedLabel: { type: ["string", "null"] }, transcription: { type: "string" }, visualDescription: { type: ["string", "null"] }, visualRect: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } }, required: ["x", "y", "width", "height"] }, confidence: { type: "string", enum: ["high", "medium", "low"] },
}, required: ["printedLabel", "normalizedLabel", "transcription", "visualDescription", "visualRect", "confidence"] } } }, required: ["items"] };

const REGION_PADDING_SOURCE_PIXELS = 12;
function clamp(value: number) { return Math.min(1, Math.max(0, value)); }
function normalizeRect(rect: { x: number; y: number; width: number; height: number }, sourceWidth: number, sourceHeight: number, padding = REGION_PADDING_SOURCE_PIXELS): NormalizedRect | null {
  const x = clamp((rect.x - padding) / sourceWidth); const y = clamp((rect.y - padding) / sourceHeight);
  const right = clamp((rect.x + rect.width + padding) / sourceWidth); const bottom = clamp((rect.y + rect.height + padding) / sourceHeight);
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}
function visualRegion(rect: z.infer<typeof VisualRectSchema>, index: number, sourceWidth: number, sourceHeight: number) {
  const normalized = normalizeRect(rect, sourceWidth, sourceHeight);
  if (normalized) return { rect: normalized, source: "openai-visual" as const };
  return { rect: { x: 0.08, y: Math.min(0.9, 0.06 + index * 0.095), width: 0.84, height: 0.07 }, source: "geometric-fallback" as const };
}
function resultConfidence(items: Array<{ confidence: Confidence }>): Confidence {
  if (items.some((item) => item.confidence === "low")) return "low";
  if (items.some((item) => item.confidence === "medium")) return "medium";
  return "high";
}
function questionPrompt(request: AnalyzePageRequest) { return `Extract every clearly visible numbered or lettered printed assessment question or subpart from this page. If any question text is visible, do not return an empty items array. Preserve printed labels, physical order, shared stems, and marks when visible. visualRect is required in source-image pixels { x, y, width, height } for every item. Do not invent text or marks. Page: ${request.pageIndex + 1}/${request.pageCount}.`; }
function answerPrompt(request: AnalyzePageRequest) { return `Extract distinct handwritten answer blocks from this page. Preserve readable transcription, identify labels only when actually written, and do not infer correctness. visualRect is required in source-image pixels { x, y, width, height } for every item. Known question labels: ${JSON.stringify(request.questionIndex ?? [])}.`; }

/** Performs visual extraction with the OpenAI Responses API for one prepared image page. */
export async function analyzeLivePage(request: AnalyzePageRequest, image: { bytes: Uint8Array; mimeType: string }): Promise<AnalyzePageResult> {
  if (request.kind === "questions") {
    let output = await generateOpenAiJson({ prompt: questionPrompt(request), schema: QUESTION_JSON_SCHEMA, resultSchema: QuestionExtractionSchema, image });
    if (output.items.length === 0) {
      output = await generateOpenAiJson({
        prompt: `${questionPrompt(request)}\n\nReinspect the page at high detail. This is a recovery pass after an empty result. Look for question numbers at the left margin, wrapped lines, and subparts. Return at least one item when any printed question is present; use a conservative visualRect around the complete visible item.`,
        schema: QUESTION_JSON_SCHEMA,
        resultSchema: QuestionExtractionSchema,
        image,
      });
    }
    const questions = output.items.map((item, index) => {
      const region = visualRegion(item.visualRect, index, request.sourceWidth, request.sourceHeight);
      return { id: randomUUID(), ordinal: index + 1, printedLabel: item.printedLabel, number: item.number, part: item.part, sharedStem: item.sharedStem, text: item.text, effectiveText: item.effectiveText, maxMarks: item.maxMarks, sourceRegions: [{ pageIndex: request.pageIndex, rect: region.rect, source: region.source, confidence: item.confidence }], confidence: item.confidence, warnings: [...item.warnings, "OpenAI visual extraction supplied this region; review the overlay before use."] };
    });
    return { kind: request.kind, pageIndex: request.pageIndex, questions, answerCandidates: [], warnings: [], confidence: resultConfidence(questions), mocked: false };
  }
  const output = await generateOpenAiJson({ prompt: answerPrompt(request), schema: ANSWER_JSON_SCHEMA, resultSchema: AnswerExtractionSchema, image });
  const answerCandidates = output.items.map((item, index) => {
    const region = visualRegion(item.visualRect, index, request.sourceWidth, request.sourceHeight);
    return { id: randomUUID(), printedLabel: item.printedLabel, normalizedLabel: item.normalizedLabel, transcription: item.transcription, visualDescription: item.visualDescription, regions: [{ pageIndex: request.pageIndex, rect: region.rect, source: region.source, confidence: item.confidence }], confidence: item.confidence };
  });
  return { kind: request.kind, pageIndex: request.pageIndex, questions: [], answerCandidates, warnings: [], confidence: resultConfidence(answerCandidates), mocked: false };
}
