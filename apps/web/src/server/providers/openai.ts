import "server-only";

import { z } from "zod";

import { getOpenAiModel, isOpenAiConfigured } from "@/server/providers/config";
import { isRetriableStatus, ProviderError, retryProvider } from "@/server/providers/errors";

type JsonSchema = Record<string, unknown>;

export type OpenAiJsonInput<T> = {
  prompt: string;
  schema: JsonSchema;
  resultSchema: z.ZodType<T>;
  image?: { bytes: Uint8Array; mimeType: string };
  maxOutputTokens?: number;
};

const ResponsesPayloadSchema = z.object({
  status: z.string().optional(),
  output_text: z.string().optional(),
  error: z.object({ code: z.string().optional() }).optional(),
  output: z.array(z.object({
    type: z.string(),
    content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
  })).optional(),
});

function outputText(payload: unknown): string {
  const parsed = ResponsesPayloadSchema.safeParse(payload);
  if (!parsed.success || parsed.data.status === "failed" || parsed.data.status === "incomplete") {
    throw new ProviderError("OPENAI_RESPONSE_INVALID", false);
  }
  const text = parsed.data.output_text
    ?? parsed.data.output?.flatMap((item) => item.content ?? []).filter((content) => content.type === "output_text").map((content) => content.text ?? "").join("")
    ?? "";
  if (!text.trim()) throw new ProviderError("OPENAI_RESPONSE_INVALID", false);
  return text.trim();
}

function parseModelJson<T>(text: string, resultSchema: z.ZodType<T>): T {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ProviderError("OPENAI_JSON_INVALID", false);
  }
  const parsed = resultSchema.safeParse(json);
  if (!parsed.success) throw new ProviderError("OPENAI_SCHEMA_INVALID", false);
  return parsed.data;
}

/** OpenAI strict JSON Schema requires closed object shapes and required keys. */
function strictJsonSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strictJsonSchema);
  if (!value || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  const output: Record<string, unknown> = Object.fromEntries(Object.entries(source).map(([key, entry]) => [key, strictJsonSchema(entry)]));
  if (output.type === "object" || "properties" in output) {
    const properties = output.properties as Record<string, unknown> | undefined;
    if (properties) {
      output.properties = Object.fromEntries(Object.entries(properties).map(([key, entry]) => [key, strictJsonSchema(entry)]));
      output.required = Object.keys(properties);
    }
    output.additionalProperties = false;
  }
  if (output.items) output.items = strictJsonSchema(output.items);
  return output;
}

async function requestOpenAiText<T>(input: OpenAiJsonInput<T>, prompt: string, includeImage: boolean): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey || !isOpenAiConfigured()) throw new ProviderError("OPENAI_NOT_CONFIGURED", false);
  const content: Array<Record<string, unknown>> = [{ type: "input_text", text: prompt }];
  if (includeImage && input.image) {
    content.push({
      type: "input_image",
      image_url: `data:${input.image.mimeType};base64,${Buffer.from(input.image.bytes).toString("base64")}`,
      detail: "high",
    });
  }
  const requestBody = {
    model: getOpenAiModel(),
    input: [{ role: "user", content }],
    text: { format: { type: "json_schema", name: "assessment_result", strict: true, schema: strictJsonSchema(input.schema) } },
    max_output_tokens: input.maxOutputTokens ?? 4_096,
    store: false,
  };

  return retryProvider(async () => {
    let response: Response;
    try {
      response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Cache-Control": "no-store" },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new ProviderError("OPENAI_NETWORK_FAILURE", true);
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new ProviderError("OPENAI_AUTH_FAILED", false);
      if (response.status === 400) throw new ProviderError("OPENAI_REQUEST_INVALID", false);
      throw new ProviderError("OPENAI_REQUEST_FAILED", isRetriableStatus(response.status));
    }
    return outputText(await response.json().catch(() => undefined));
  });
}

function repairPrompt(input: OpenAiJsonInput<unknown>, invalidOutput: string) {
  return `${input.prompt}\n\nYour previous response did not match the required JSON shape. Return one corrected JSON object only. Do not add markdown or commentary. Preserve only information supported by the page.\nPrevious response:\n${invalidOutput.slice(0, 24_000)}`;
}

/** Uses the OpenAI Responses API with image input and JSON Schema output. */
export async function generateOpenAiJson<T>(input: OpenAiJsonInput<T>): Promise<T> {
  const firstOutput = await requestOpenAiText(input, input.prompt, true);
  try {
    return parseModelJson(firstOutput, input.resultSchema);
  } catch (error) {
    if (!(error instanceof ProviderError) || !["OPENAI_JSON_INVALID", "OPENAI_SCHEMA_INVALID"].includes(error.code)) throw error;
    const repairedOutput = await requestOpenAiText(input, repairPrompt(input, firstOutput), true);
    return parseModelJson(repairedOutput, input.resultSchema);
  }
}
