import { mapAnswers } from "@/domain/mapping";
import { MappingRequestSchema, MappingResultSchema } from "@/domain/schemas";
import { noStoreHeaders, parseJson } from "@/lib/api";

export async function POST(request: Request) {
  const parsed = await parseJson(request, MappingRequestSchema);
  if ("error" in parsed) return parsed.error;
  return Response.json(MappingResultSchema.parse(mapAnswers(parsed.data.questions, parsed.data.answerCandidates)), { headers: noStoreHeaders });
}
