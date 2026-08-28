import { estimateGrades, gradeInputReferencesKnownQuestions } from "@/domain/grading";
import { GradeRequestSchema, GradeSummarySchema } from "@/domain/schemas";
import { jsonError, noStoreHeaders, parseJson } from "@/lib/api";

export async function POST(request: Request) {
  const parsed = await parseJson(request, GradeRequestSchema);
  if ("error" in parsed) return parsed.error;
  if (!gradeInputReferencesKnownQuestions(parsed.data)) {
    return jsonError("grading", "UNKNOWN_QUESTION", "A grade mapping references a question that is not in this assessment.");
  }
  return Response.json(GradeSummarySchema.parse(estimateGrades(parsed.data)), { headers: noStoreHeaders });
}
