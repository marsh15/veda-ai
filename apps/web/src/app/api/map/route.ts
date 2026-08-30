import { mapAnswers } from "@veda-ai/core/mapping";
import { MappingRequestSchema, MappingResultSchema } from "@veda-ai/core/schemas";
import { noStoreHeaders, parseJson } from "@/lib/api";
import { getAnalysisMode } from "@/server/providers/config";
import { mapWithSemanticReconciliation } from "@/server/providers/mapping";

export async function POST(request: Request) {
  const parsed = await parseJson(request, MappingRequestSchema);
  if ("error" in parsed) return parsed.error;
  const result = getAnalysisMode() === "live"
    ? await mapWithSemanticReconciliation(parsed.data.questions, parsed.data.answerCandidates)
    : mapAnswers(parsed.data.questions, parsed.data.answerCandidates);
  return Response.json(MappingResultSchema.parse(result), { headers: noStoreHeaders });
}
