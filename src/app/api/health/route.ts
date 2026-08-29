import { HealthResponseSchema } from "@/domain/schemas";
import { noStoreHeaders } from "@/lib/api";
import { getAnalysisMode, getGeminiModel, isGeminiConfigured, isVisionConfigured } from "@/server/providers/config";

export async function GET() {
  const mode = getAnalysisMode();
  const body = HealthResponseSchema.parse({
    status: mode === "unavailable" ? "unavailable" : "ready",
    mode,
    providers: {
      visionConfigured: isVisionConfigured(),
      geminiConfigured: isGeminiConfigured(),
      model: getGeminiModel(),
    },
  });
  return Response.json(body, { headers: noStoreHeaders });
}
