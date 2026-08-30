import "server-only";

export type AnalysisMode = "fixture" | "live" | "unavailable";

export function getAnalysisMode(): AnalysisMode {
  if (process.env.ANALYSIS_MODE === "fixture") return "fixture";
  return isLiveAnalysisConfigured() ? "live" : "unavailable";
}

export function isOpenAiConfigured() {
  return Boolean(process.env.OPENAI_API_KEY);
}

export function isLiveAnalysisConfigured() {
  return isOpenAiConfigured();
}

export function getOpenAiModel() {
  return process.env.OPENAI_MODEL ?? "gpt-5.4-mini";
}
