import { HealthResponseSchema } from "@veda-ai/core/schemas";
import { noStoreHeaders } from "@/lib/api";
import { getAnalysisMode, getOpenAiModel, isOpenAiConfigured } from "@/server/providers/config";

export async function GET() {
  const mode = getAnalysisMode();
  const body = HealthResponseSchema.parse({
    status: mode === "unavailable" ? "unavailable" : "ready",
    mode,
    providers: {
      openAiConfigured: isOpenAiConfigured(),
      model: getOpenAiModel(),
    },
  });
  return Response.json(body, { headers: noStoreHeaders });
}
