import { estimateGrades, gradeInputReferencesKnownQuestions } from "@/domain/grading";
import { GradeRequestSchema, GradeSummarySchema } from "@/domain/schemas";
import { jsonError, noStoreHeaders, parseJson } from "@/lib/api";
import { getAnalysisMode, isGeminiConfigured } from "@/server/providers/config";
import { gradeWithGemini, unavailableGradeSummary } from "@/server/providers/grading";

export async function POST(request: Request) {
  const parsed = await parseJson(request, GradeRequestSchema);
  if ("error" in parsed) return parsed.error;
  if (!gradeInputReferencesKnownQuestions(parsed.data)) {
    return jsonError("grading", "UNKNOWN_QUESTION", "A grade mapping references a question that is not in this assessment.");
  }
  if (getAnalysisMode() === "fixture") return Response.json(GradeSummarySchema.parse(estimateGrades(parsed.data)), { headers: noStoreHeaders });
  if (!isGeminiConfigured()) return Response.json(GradeSummarySchema.parse(unavailableGradeSummary(parsed.data)), { headers: noStoreHeaders });
  try {
    return Response.json(GradeSummarySchema.parse(await gradeWithGemini(parsed.data)), { headers: noStoreHeaders });
  } catch {
    return Response.json(GradeSummarySchema.parse(unavailableGradeSummary(parsed.data)), { headers: noStoreHeaders });
  }
}
