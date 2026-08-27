import type { AnswerCandidate, Grade, GradeRequest, GradeSummary, Question } from "@/domain/schemas";

function getQuestion(request: GradeRequest, questionId: string): Question | undefined {
  return request.questions.find((question) => question.id === questionId);
}

function getAnswers(request: GradeRequest, candidateIds: string[]): AnswerCandidate[] {
  return candidateIds.flatMap((id) => {
    const candidate = request.answerCandidates.find((item) => item.id === id);
    return candidate ? [candidate] : [];
  });
}

/** Safe local estimate used by the demo. It intentionally makes no correctness claim. */
export function estimateGrades(request: GradeRequest): GradeSummary {
  const grades: Grade[] = request.questions.map((question) => {
    const mapping = request.mappings.find((item) => item.questionId === question.id);
    if (!mapping || mapping.status === "unanswered") {
      return {
        questionId: question.id, status: "unanswered", score: 0, maxScore: question.maxMarks,
        verdict: "not-gradable", feedback: "No mapped answer is available for AI-estimated feedback.", confidence: "high", assumptions: [],
      };
    }

    if (mapping.status === "needs-review") {
      return {
        questionId: question.id, status: "unavailable", score: null, maxScore: question.maxMarks,
        verdict: "not-gradable", feedback: "Resolve the mapping before requesting AI-estimated feedback.", confidence: "low", assumptions: ["Mapping is ambiguous."],
      };
    }

    const answers = getAnswers(request, mapping.answerCandidateIds);
    const combinedText = answers.map((answer) => answer.transcription).join(" ");
    if (!combinedText.trim()) {
      return {
        questionId: question.id, status: "unavailable", score: null, maxScore: question.maxMarks,
        verdict: "not-gradable", feedback: "The mapped answer has no readable transcription.", confidence: "low", assumptions: [],
      };
    }

    if (question.maxMarks === null) {
      return {
        questionId: question.id, status: "graded", score: null, maxScore: null,
        verdict: "partial", feedback: "AI-estimated feedback: a mapped response is available, but the paper gives no maximum mark.", confidence: "low", assumptions: ["No answer key or rubric was supplied."],
      };
    }

    const hasDiagram = answers.some((answer) => answer.visualDescription);
    const score = Math.max(1, Math.round(question.maxMarks * (hasDiagram ? 0.75 : 0.6)));
    return {
      questionId: question.id, status: "graded", score, maxScore: question.maxMarks,
      verdict: score === question.maxMarks ? "correct" : "partial",
      feedback: "AI-estimated feedback: response appears relevant; verify against the marking scheme.", confidence: "low", assumptions: ["This fixture estimator does not use an answer key or provider."],
    };
  });

  const numerical = grades.filter((grade) => grade.score !== null && grade.maxScore !== null);
  const totalScore = numerical.reduce((sum, grade) => sum + (grade.score ?? 0), 0);
  const totalMaxScore = numerical.reduce((sum, grade) => sum + (grade.maxScore ?? 0), 0);
  return {
    grades,
    totalScore: numerical.length ? totalScore : null,
    totalMaxScore: totalMaxScore || null,
    summary: "AI-estimated feedback only. Verify all scores against the marking scheme.",
    provisional: true,
  };
}

export function gradeInputReferencesKnownQuestions(request: GradeRequest): boolean {
  return request.mappings.every((mapping) => Boolean(getQuestion(request, mapping.questionId)));
}
