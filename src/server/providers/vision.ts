import "server-only";

import { z } from "zod";

import { isVisionConfigured } from "@/server/providers/config";
import { isRetriableStatus, ProviderError, retryProvider } from "@/server/providers/errors";

const VisionResponseSchema = z.object({
  responses: z.array(z.object({
    error: z.object({ code: z.number().optional(), message: z.string().optional() }).optional(),
    fullTextAnnotation: z.object({
      pages: z.array(z.object({
        blocks: z.array(z.object({
          paragraphs: z.array(z.object({
            words: z.array(z.object({
              symbols: z.array(z.object({ text: z.string() })).default([]),
              boundingBox: z.object({ vertices: z.array(z.object({ x: z.number().optional(), y: z.number().optional() })).default([]) }).optional(),
            })).default([]),
          })).default([]),
        })).default([]),
      })).default([]),
    }).optional(),
  })).min(1),
});

export type OcrLine = {
  id: string;
  text: string;
  rect: { x: number; y: number; width: number; height: number };
};

function base64(bytes: Uint8Array) {
  return Buffer.from(bytes).toString("base64");
}

function toLine(id: string, words: Array<{ symbols: Array<{ text: string }>; boundingBox?: { vertices: Array<{ x?: number; y?: number }> } }>): OcrLine | null {
  // Vision returns symbols for characters and words for actual token gaps.
  // Joining every symbol with spaces turns "Q1" into "Q 1", which breaks
  // label extraction and makes the conservative OCR fallback unreliable.
  const text = words.map((word) => word.symbols.map((symbol) => symbol.text).join("")).join(" ").replace(/\s+/g, " ").trim();
  const vertices = words.flatMap((word) => word.boundingBox?.vertices ?? []).filter((vertex) => Number.isFinite(vertex.x) && Number.isFinite(vertex.y));
  if (!text || vertices.length === 0) return null;
  const xs = vertices.map((vertex) => vertex.x as number);
  const ys = vertices.map((vertex) => vertex.y as number);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const right = Math.max(...xs);
  const bottom = Math.max(...ys);
  if (right <= left || bottom <= top) return null;
  return { id, text, rect: { x: left, y: top, width: right - left, height: bottom - top } };
}

/** Calls Cloud Vision DOCUMENT_TEXT_DETECTION and returns geometry-bearing OCR lines. */
export async function detectDocumentText(image: Uint8Array): Promise<OcrLine[]> {
  const apiKey = process.env.GOOGLE_CLOUD_VISION_API_KEY;
  if (!apiKey || !isVisionConfigured()) throw new ProviderError("VISION_NOT_CONFIGURED", false);

  const body = {
    requests: [{
      image: { content: base64(image) },
      features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
      imageContext: { languageHints: ["en"] },
    }],
  };

  const payload = await retryProvider(async () => {
    let response: Response;
    try {
      response = await fetch("https://vision.googleapis.com/v1/images:annotate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "x-goog-api-key": apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(25_000),
      });
    } catch {
      throw new ProviderError("VISION_NETWORK_FAILURE", true);
    }
    if (!response.ok) throw new ProviderError("VISION_REQUEST_FAILED", isRetriableStatus(response.status));
    const json: unknown = await response.json().catch(() => undefined);
    const parsed = VisionResponseSchema.safeParse(json);
    if (!parsed.success || parsed.data.responses[0]?.error) throw new ProviderError("VISION_RESPONSE_INVALID", false);
    return parsed.data;
  });

  const pages = payload.responses[0]?.fullTextAnnotation?.pages ?? [];
  const lines: OcrLine[] = [];
  let lineNumber = 1;
  pages.forEach((page, pageOffset) => {
    page.blocks.forEach((block) => block.paragraphs.forEach((paragraph) => {
      const line = toLine(`p${pageOffset + 1}-l${lineNumber}`, paragraph.words);
      lineNumber += 1;
      if (line) lines.push(line);
    }));
  });
  if (lines.length === 0) throw new ProviderError("VISION_NO_TEXT", false);
  return lines;
}
