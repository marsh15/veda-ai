import { sampleAnswerCandidates, sampleQuestions } from "@/domain/fixtures";
import { AnalyzePageRequestSchema, AnalyzePageResultSchema } from "@/domain/schemas";
import { noStoreHeaders, parseJson } from "@/lib/api";

/**
 * Contract-preserving local implementation. Provider adapters belong behind this
 * boundary so the UI never receives credentials or raw provider failures.
 */
export async function POST(request: Request) {
  const parsed = await parseJson(request, AnalyzePageRequestSchema);
  if ("error" in parsed) return parsed.error;
  const { kind, pageIndex } = parsed.data;
  const body = AnalyzePageResultSchema.parse({
    kind,
    pageIndex,
    questions: kind === "questions" ? sampleQuestions.filter((question) => question.sourceRegions.some((region) => region.pageIndex === pageIndex)) : [],
    answerCandidates: kind === "answers" ? sampleAnswerCandidates.filter((answer) => answer.regions.some((region) => region.pageIndex === pageIndex)) : [],
    warnings: ["Mock analysis is active. Configure the server-only providers for live document extraction."],
    confidence: "medium",
    mocked: true,
  });
  return Response.json(body, { headers: noStoreHeaders });
}
