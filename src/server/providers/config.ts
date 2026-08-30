import "server-only";

export type AnalysisMode = "fixture" | "live" | "unavailable";

export function getAnalysisMode(): AnalysisMode {
  if (process.env.ANALYSIS_MODE === "fixture") return "fixture";
  return isLiveAnalysisConfigured() ? "live" : "unavailable";
}

export function isVisionConfigured() {
  return Boolean(process.env.GOOGLE_CLOUD_VISION_API_KEY);
}

export function isGeminiConfigured() {
  return Boolean(process.env.GEMINI_API_KEY);
}

export function isLiveAnalysisConfigured() {
  // Vision enriches Gemini extraction with OCR geometry, but Gemini can still
  // extract visual regions when Vision is unavailable or intentionally omitted.
  return isGeminiConfigured();
}

export function getGeminiModel() {
  return process.env.GEMINI_MODEL ?? "gemini-3.7-flash";
}
