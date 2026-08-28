import { HealthResponseSchema } from "@/domain/schemas";
import { noStoreHeaders } from "@/lib/api";

export async function GET() {
  const body = HealthResponseSchema.parse({
    status: "ready",
    mode: "mock",
    providers: {
      visionConfigured: Boolean(process.env.GOOGLE_CLOUD_VISION_API_KEY),
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      model: process.env.GEMINI_MODEL ?? "gemini-3.7-flash",
    },
  });
  return Response.json(body, { headers: noStoreHeaders });
}
