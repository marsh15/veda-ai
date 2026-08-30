import { afterEach, describe, expect, it, vi } from "vitest";

import type { AnalyzePageRequest } from "@veda-ai/core/schemas";
import { analyzeLivePage } from "@/server/providers/analyze";

const request = (kind: "questions" | "answers"): AnalyzePageRequest => ({ kind, pageIndex: 0, pageCount: 1, sourceWidth: 1_000, sourceHeight: 1_000, sha256: "a".repeat(64) });
const image = { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), mimeType: "image/jpeg" };
function response(text: string) { return new Response(JSON.stringify({ status: "completed", error: null, incomplete_details: null, output: [{ type: "message", content: [{ type: "output_text", text, annotations: [] }] }] }), { status: 200, headers: { "content-type": "application/json" } }); }

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("OpenAI live analysis", () => {
  it("uses OpenAI visual regions and keeps the image/key server-side", async () => {
    vi.stubEnv("OPENAI_API_KEY", "openai-test-key");
    vi.stubEnv("OPENAI_MODEL", "test-model");
    const fetchMock = vi.fn().mockResolvedValue(response(JSON.stringify({ items: [{
      printedLabel: "Q1", number: "1", part: null, sharedStem: null, text: "Explain the result.", effectiveText: "Explain the result.", maxMarks: null,
      visualRect: { x: 100, y: 180, width: 700, height: 120 }, confidence: "medium", warnings: [],
    }] })));
    vi.stubGlobal("fetch", fetchMock);

    const result = await analyzeLivePage(request("questions"), image);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.openai.com/v1/responses");
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: "Bearer openai-test-key" });
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({ model: "test-model", store: false, text: { format: { type: "json_schema", strict: true } } });
    expect(body.input[0].content[1].image_url).toContain("data:image/jpeg;base64,");
    expect(result.questions[0]).toMatchObject({ printedLabel: "Q1", sourceRegions: [{ source: "openai-visual" }] });
    const rect = result.questions[0]?.sourceRegions[0]?.rect;
    expect(rect?.x).toBeCloseTo(0.088);
    expect(rect?.y).toBeCloseTo(0.168);
    expect(rect?.width).toBeCloseTo(0.724);
    expect(rect?.height).toBeCloseTo(0.144);
  });

  it("repairs a malformed structured result once", async () => {
    vi.stubEnv("OPENAI_API_KEY", "openai-test-key");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(JSON.stringify({ items: [{ printedLabel: "Q1" }] })))
      .mockResolvedValueOnce(response(JSON.stringify({ items: [{
        printedLabel: "Q1", number: "1", part: null, sharedStem: null, text: "Explain the result.", effectiveText: "Explain the result.", maxMarks: null,
        visualRect: { x: 100, y: 180, width: 700, height: 120 }, confidence: "medium", warnings: [],
      }] })));
    vi.stubGlobal("fetch", fetchMock);

    const result = await analyzeLivePage(request("questions"), image);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const repairRequest = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(repairRequest.input[0].content[0].text).toContain("previous response did not match");
    expect(result.questions).toHaveLength(1);
  });

  it("reinspects a page when the first pass returns no questions", async () => {
    vi.stubEnv("OPENAI_API_KEY", "openai-test-key");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(JSON.stringify({ items: [] })))
      .mockResolvedValueOnce(response(JSON.stringify({ items: [{
        printedLabel: "Q1", number: "1", part: null, sharedStem: null, text: "Explain the result.", effectiveText: "Explain the result.", maxMarks: null,
        visualRect: { x: 100, y: 180, width: 700, height: 120 }, confidence: "medium", warnings: [],
      }] })));
    vi.stubGlobal("fetch", fetchMock);

    const result = await analyzeLivePage(request("questions"), image);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)).input[0].content[0].text).toContain("recovery pass");
    expect(result.questions).toHaveLength(1);
  });
});
