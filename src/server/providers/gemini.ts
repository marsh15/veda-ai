import "server-only";

import { z } from "zod";

import { getGeminiModel, isGeminiConfigured } from "@/server/providers/config";
import { isRetriableStatus, ProviderError, retryProvider } from "@/server/providers/errors";

const InteractionResponseSchema = z.object({
  status: z.string().optional(),
  steps: z.array(z.object({
    type: z.string(),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })).default([]),
  })).default([]),
});

type JsonSchema = Record<string, unknown>;

export type GeminiJsonInput<T> = {
  prompt: string;
  schema: JsonSchema;
  resultSchema: z.ZodType<T>;
  image?: { bytes: Uint8Array; mimeType: string };
  maxOutputTokens?: number;
};

function outputTextFromSteps(payload: unknown) {
  const parsed = InteractionResponseSchema.safeParse(payload);
  if (!parsed.success || (parsed.data.status && parsed.data.status !== "completed")) {
    throw new ProviderError("GEMINI_RESPONSE_INVALID", false);
  }
  const modelOutput = [...parsed.data.steps].reverse().find((step) => step.type === "model_output");
  const text = modelOutput?.content.filter((content) => content.type === "text").map((content) => content.text ?? "").join("").trim();
  if (!text) throw new ProviderError("GEMINI_RESPONSE_INVALID", false);
  return text;
}

function parseModelJson<T>(text: string, resultSchema: z.ZodType<T>): T {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ProviderError("GEMINI_JSON_INVALID", false);
  }
  const parsed = resultSchema.safeParse(json);
  if (!parsed.success) throw new ProviderError("GEMINI_SCHEMA_INVALID", false);
  return parsed.data;
}

async function requestGeminiText<T>(input: GeminiJsonInput<T>, prompt: string, includeImage: boolean): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !isGeminiConfigured()) throw new ProviderError("GEMINI_NOT_CONFIGURED", false);

  const requestBody = {
    model: getGeminiModel(),
    input: [
      { type: "text", text: prompt },
      ...(includeImage && input.image ? [{ type: "image", data: Buffer.from(input.image.bytes).toString("base64"), mime_type: input.image.mimeType }] : []),
    ],
    response_format: { type: "text", mime_type: "application/json", schema: input.schema },
    generation_config: { max_output_tokens: input.maxOutputTokens ?? 4_096 },
    store: false,
  };

  return retryProvider(async () => {
    let response: Response;
    try {
      response = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
          "Cache-Control": "no-store",
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new ProviderError("GEMINI_NETWORK_FAILURE", true);
    }
    if (!response.ok) throw new ProviderError("GEMINI_REQUEST_FAILED", isRetriableStatus(response.status));
    return outputTextFromSteps(await response.json().catch(() => undefined));
  });
}

function repairPrompt(input: GeminiJsonInput<unknown>, invalidOutput: string) {
  // The failed output is already model-provided content from this request. It is
  // deliberately not logged or persisted, but is included once so Gemini can
  // repair malformed JSON without asking the application to guess its meaning.
  return `${input.prompt}\n\nYour previous response was not valid for the required JSON schema. Return one corrected JSON object only. Do not add markdown or commentary. Preserve only information supported by the page.\nPrevious response:\n${invalidOutput.slice(0, 24_000)}`;
}

/**
 * Gemini's current Interactions API uses response_format { type: "text",
 * mime_type: "application/json", schema } and returns model content in steps.
 * Official docs: https://ai.google.dev/gemini-api/docs/structured-output
 */
export async function generateGeminiJson<T>(input: GeminiJsonInput<T>): Promise<T> {
  const firstOutput = await requestGeminiText(input, input.prompt, true);
  try {
    return parseModelJson(firstOutput, input.resultSchema);
  } catch (error) {
    if (!(error instanceof ProviderError) || !["GEMINI_JSON_INVALID", "GEMINI_SCHEMA_INVALID"].includes(error.code)) throw error;

    // Exactly one schema-repair request is made. A malformed repair response is
    // propagated so the caller can select its non-generative fallback.
    const repairedOutput = await requestGeminiText(input, repairPrompt(input, firstOutput), true);
    return parseModelJson(repairedOutput, input.resultSchema);
  }
}
