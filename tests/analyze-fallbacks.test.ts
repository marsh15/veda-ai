import { afterEach, describe, expect, it, vi } from "vitest";

import type { AnalyzePageRequest } from "@/domain/schemas";
import { analyzeLivePage } from "@/server/providers/analyze";

const request = (kind: "questions" | "answers"): AnalyzePageRequest => ({
  kind,
  pageIndex: 0,
  pageCount: 1,
  sourceWidth: 1_000,
  sourceHeight: 1_000,
  sha256: "a".repeat(64),
});

const image = { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), mimeType: "image/jpeg" };

function interactionResponse(text: string) {
  return new Response(JSON.stringify({
    status: "completed",
    steps: [{ type: "model_output", content: [{ type: "text", text }] }],
  }), { status: 200, headers: { "content-type": "application/json" } });
}

function visionResponse() {
  const word = (text: string, x: number, y: number) => ({
    symbols: [...text].map((character) => ({ text: character })),
    boundingBox: { vertices: [{ x, y }, { x: x + 80, y }, { x: x + 80, y: y + 24 }, { x, y: y + 24 }] },
  });
  return new Response(JSON.stringify({
    responses: [{
      fullTextAnnotation: {
        pages: [{ blocks: [{ paragraphs: [
          { words: [word("Q1", 40, 80), word("Explain", 130, 80)] },
          { words: [word("Working", 60, 120)] },
          { words: [word("11(a)", 40, 300), word("Calculate", 130, 300)] },
        ] }] }],
      },
    }],
  }), { status: 200, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("live analysis fallbacks", () => {
  it("uses Gemini image regions when Vision is unavailable", async () => {
    vi.stubEnv("GOOGLE_CLOUD_VISION_API_KEY", "vision-test-key");
    vi.stubEnv("GEMINI_API_KEY", "gemini-test-key");
    vi.stubEnv("GEMINI_MODEL", "gemini-test-model");
    const visualResult = interactionResponse(JSON.stringify({
      items: [{
        printedLabel: "Q1", number: "1", part: null, sharedStem: null,
        text: "Explain the result.", effectiveText: "Explain the result.", maxMarks: null,
        lineIds: [], visualRect: { x: 100, y: 180, width: 700, height: 120 }, confidence: "medium", warnings: [],
      }],
    }));
    const fetchMock = vi.fn((url: string) => Promise.resolve(url.includes("vision.googleapis.com")
      ? new Response("denied", { status: 401 })
      : visualResult));
    vi.stubGlobal("fetch", fetchMock);

    const result = await analyzeLivePage(request("questions"), image);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.mocked).toBe(false);
    expect(result.questions).toHaveLength(1);
    expect(result.questions[0]).toMatchObject({ printedLabel: "Q1", sourceRegions: [{ source: "gemini-visual" }] });
    const rect = result.questions[0]?.sourceRegions[0]?.rect;
    expect(rect?.x).toBeCloseTo(0.088);
    expect(rect?.y).toBeCloseTo(0.168);
    expect(rect?.width).toBeCloseTo(0.724);
    expect(rect?.height).toBeCloseTo(0.144);
    expect(result.warnings.join(" ")).toContain("Gemini visual extraction");
  });

  it("performs one repair request, then returns only conservative OCR label blocks", async () => {
    vi.stubEnv("GOOGLE_CLOUD_VISION_API_KEY", "vision-test-key");
    vi.stubEnv("GEMINI_API_KEY", "gemini-test-key");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(visionResponse())
      .mockResolvedValueOnce(interactionResponse(JSON.stringify({ items: [{ printedLabel: "Q1" }] })))
      .mockResolvedValueOnce(interactionResponse("not valid JSON"));
    vi.stubGlobal("fetch", fetchMock);

    const result = await analyzeLivePage(request("answers"), image);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const repairRequest = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body));
    expect(repairRequest.input[0].text).toContain("previous response was not valid");
    expect(result.confidence).toBe("low");
    expect(result.answerCandidates).toHaveLength(2);
    expect(result.answerCandidates.map((candidate) => candidate.printedLabel)).toEqual(["Q1", "11(a)"]);
    expect(result.answerCandidates.every((candidate) => candidate.regions[0]?.source === "vision-lines")).toBe(true);
    expect(result.warnings.join(" ")).toContain("conservative OCR label blocks");
  });
});
