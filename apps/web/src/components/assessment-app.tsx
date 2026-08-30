"use client";

import { useReducer, useRef, useState, useTransition, type CSSProperties } from "react";
import Link from "next/link";

import { SAMPLE_ANSWER_PAGE_COUNT, sampleAnswerCandidates, sampleQuestions } from "@veda-ai/core/fixtures";
import { estimateGrades } from "@veda-ai/core/grading";
import { assignAnswerMapping, clearAnswerMapping, mapAnswers } from "@veda-ai/core/mapping";
import { mapWithConcurrency, prepareDocument, revokePreparedPageUrls, validateDocumentFiles, type PreparedPage } from "@/lib/document-prep";
import type { AnswerCandidate, AnswerMapping, AnalyzePageResult, GradeSummary, MappingResult, NormalizedRegion, Question } from "@veda-ai/core/schemas";

type DocumentKind = "questions" | "answers";
type Phase = "idle" | "preprocessing" | "extracting_questions" | "extracting_answers" | "mapping" | "grading" | "complete" | "error";
type Tab = "questions" | "answers";

type SessionState = { phase: Phase; isSample: boolean; notice: string | null };
type SessionAction = { type: "START"; sample: boolean } | { type: "PROGRESS"; phase: Phase } | { type: "DONE" } | { type: "ERROR"; notice: string } | { type: "RESET" };

const initialSession: SessionState = { phase: "idle", isSample: false, notice: null };
const phaseDetails: Record<Exclude<Phase, "idle" | "complete" | "error">, { copy: string; progress: number }> = {
  preprocessing: { copy: "Preparing document pages", progress: 24 },
  extracting_questions: { copy: "Finding printed questions", progress: 52 },
  extracting_answers: { copy: "Locating handwritten answers", progress: 68 },
  mapping: { copy: "Reconciling answer labels", progress: 84 },
  grading: { copy: "Estimating feedback", progress: 92 },
};
function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  if (action.type === "START") return { phase: "preprocessing", isSample: action.sample, notice: null };
  if (action.type === "PROGRESS") return { ...state, phase: action.phase };
  if (action.type === "DONE") return { ...state, phase: "complete" };
  if (action.type === "ERROR") return { ...state, phase: "error", notice: action.notice };
  return initialSession;
}

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

type PageOutcome = { result: AnalyzePageResult | null; warning: string | null };
type FailedPage = { kind: DocumentKind; page: PreparedPage; message: string };

function fixtureGrades(mappings: AnswerMapping[]) {
  return estimateGrades({ questions: sampleQuestions, answerCandidates: sampleAnswerCandidates, mappings });
}

function unavailableGrades(questions: Question[], message: string): GradeSummary {
  return {
    grades: questions.map((question) => ({
      questionId: question.id,
      status: "unavailable",
      score: null,
      maxScore: question.maxMarks,
      verdict: "not-gradable",
      feedback: message,
      confidence: "low",
      assumptions: [message],
    })),
    totalScore: null,
    totalMaxScore: null,
    summary: message,
    provisional: true,
  };
}

async function postJson<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store", signal });
  const payload: unknown = await response.json();
  if (!response.ok) {
    const message = typeof payload === "object" && payload !== null && "message" in payload ? String(payload.message) : "The assessment service rejected this request.";
    throw new Error(message);
  }
  return payload as T;
}

async function analyzePreparedPage(page: PreparedPage, kind: DocumentKind, questionIndex?: Array<{ id: string; printedLabel: string }>, signal?: AbortSignal): Promise<AnalyzePageResult> {
  const body = new FormData();
  body.set("image", page.file);
  body.set("kind", kind);
  body.set("pageIndex", String(page.pageIndex));
  body.set("pageCount", String(page.pageCount));
  body.set("sourceWidth", String(page.width));
  body.set("sourceHeight", String(page.height));
  body.set("sha256", page.sha256);
  if (questionIndex?.length) body.set("questionIndex", JSON.stringify(questionIndex));
  const response = await fetch("/api/analyze-page", { method: "POST", body, cache: "no-store", signal });
  const payload: unknown = await response.json();
  if (!response.ok) {
    const message = typeof payload === "object" && payload !== null && "message" in payload ? String(payload.message) : `Page ${page.pageIndex + 1} could not be analyzed.`;
    throw new Error(message);
  }
  return payload as AnalyzePageResult;
}

function validateFiles(files: File[]): string | null {
  if (files.length === 0) return "Choose a PDF or one or more ordered images.";
  if (files.length > 20) return "A logical document may contain at most 20 pages.";
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > MAX_DOCUMENT_BYTES) return "Each logical document must be 10 MB or smaller.";
  return null;
}

function fileSummary(files: File[]) {
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  return `${files.length} ${files.length === 1 ? "file" : "files"} · ${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function confidenceLabel(mapping: AnswerMapping) {
  if (mapping.status === "unanswered") return "Unanswered";
  if (mapping.status === "needs-review") return "Needs review";
  if (mapping.basis === "user-confirmed") return "Confirmed";
  return mapping.confidence === "high" ? "Matched" : "Review";
}

export function AssessmentApp() {
  const [session, dispatch] = useReducer(sessionReducer, initialSession);
  const [uploads, setUploads] = useState<Record<DocumentKind, File[]>>({ questions: [], answers: [] });
  const [uploadError, setUploadError] = useState<Record<DocumentKind, string | null>>({ questions: null, answers: null });
  const [preparedPages, setPreparedPages] = useState<Record<DocumentKind, PreparedPage[]>>({ questions: [], answers: [] });
  const [questions, setQuestions] = useState<Question[]>(sampleQuestions);
  const [answerCandidates, setAnswerCandidates] = useState<AnswerCandidate[]>(sampleAnswerCandidates);
  const [activeQuestionId, setActiveQuestionId] = useState(sampleQuestions[0].id);
  const [mappings, setMappings] = useState<AnswerMapping[]>(() => mapAnswers(sampleQuestions, sampleAnswerCandidates).mappings);
  const [gradeSummary, setGradeSummary] = useState<GradeSummary>(() => fixtureGrades(mapAnswers(sampleQuestions, sampleAnswerCandidates).mappings));
  const [workflowWarnings, setWorkflowWarnings] = useState<string[]>([]);
  const [failedPages, setFailedPages] = useState<FailedPage[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [tab, setTab] = useState<Tab>("questions");
  const [regionCursor, setRegionCursor] = useState(0);
  const [paneWidths, setPaneWidths] = useState({ questions: 300, details: 320 });
  const [isPending, startTransition] = useTransition();
  const questionInput = useRef<HTMLInputElement>(null);
  const answerInput = useRef<HTMLInputElement>(null);
  const uploadController = useRef<AbortController | null>(null);

  const activeQuestion = questions.find((question) => question.id === activeQuestionId) ?? questions[0];
  const unmatchedAnswers = answerCandidates.filter((candidate) => !mappings.some((mapping) => mapping.answerCandidateIds.includes(candidate.id)));
  const isReady = uploads.questions.length > 0 && uploads.answers.length > 0;
  const answerPageCount = session.isSample ? SAMPLE_ANSWER_PAGE_COUNT : Math.max(1, preparedPages.answers.length);
  const currentAnswerPage = preparedPages.answers[pageIndex];

  function selectQuestion(question: Question) {
    setActiveQuestionId(question.id);
    setRegionCursor(0);
    const mapping = mappings.find((item) => item.questionId === question.id);
    const region = mapping ? answerCandidates.find((answer) => mapping.answerCandidateIds.includes(answer.id))?.regions[0] : undefined;
    if (region) setPageIndex(region.pageIndex);
    if (window.matchMedia("(max-width: 720px)").matches) setTab("answers");
  }

  function resizePane(kind: "questions" | "details", amount: number) {
    const bounds = kind === "questions" ? [260, 460] : [270, 460];
    setPaneWidths((current) => ({ ...current, [kind]: Math.min(bounds[1], Math.max(bounds[0], current[kind] + amount)) }));
  }

  function resetSession() {
    uploadController.current?.abort();
    uploadController.current = null;
    revokePreparedPageUrls(preparedPages.questions);
    revokePreparedPageUrls(preparedPages.answers);
    setPreparedPages({ questions: [], answers: [] });
    setUploads({ questions: [], answers: [] });
    setUploadError({ questions: null, answers: null });
    setWorkflowWarnings([]);
    setFailedPages([]);
    setIsUploading(false);
    dispatch({ type: "RESET" });
  }

  async function chooseFiles(kind: DocumentKind, files: File[]) {
    const basicError = validateFiles(files);
    let error = basicError;
    if (!error) {
      try {
        const validation = await validateDocumentFiles(files, { maxSourceFileBytes: MAX_DOCUMENT_BYTES, maxPages: 20 });
        error = validation.issues.map((issue) => issue.message).join(" ") || null;
      } catch (reason) {
        error = reason instanceof Error ? reason.message : "The selected files could not be validated.";
      }
    }
    setUploadError((current) => ({ ...current, [kind]: error }));
    if (!error) setUploads((current) => ({ ...current, [kind]: files }));
  }

  function startSample() {
    revokePreparedPageUrls(preparedPages.questions);
    revokePreparedPageUrls(preparedPages.answers);
    setPreparedPages({ questions: [], answers: [] });
    setFailedPages([]);
    dispatch({ type: "START", sample: true });
    startTransition(() => {
      dispatch({ type: "PROGRESS", phase: "extracting_questions" });
      setQuestions(sampleQuestions);
      setAnswerCandidates(sampleAnswerCandidates);
      setMappings(mapAnswers(sampleQuestions, sampleAnswerCandidates).mappings);
      setGradeSummary(fixtureGrades(mapAnswers(sampleQuestions, sampleAnswerCandidates).mappings));
      setWorkflowWarnings([]);
      dispatch({ type: "PROGRESS", phase: "mapping" });
      dispatch({ type: "DONE" });
    });
  }

  async function startUploadWorkflow() {
    if (!isReady) return;
    const controller = new AbortController();
    uploadController.current = controller;
    const ensureCurrentRun = () => {
      if (controller.signal.aborted || uploadController.current !== controller) throw new DOMException("Assessment processing was cancelled.", "AbortError");
    };
    let preparedQuestionPages: PreparedPage[] = [];
    let preparedAnswerPages: PreparedPage[] = [];
    dispatch({ type: "START", sample: false });
    setIsUploading(true);
    try {
      [preparedQuestionPages, preparedAnswerPages] = await Promise.all([prepareDocument(uploads.questions), prepareDocument(uploads.answers)]);
      const questionPages = preparedQuestionPages;
      const answerPages = preparedAnswerPages;
      ensureCurrentRun();
      revokePreparedPageUrls(preparedPages.questions);
      revokePreparedPageUrls(preparedPages.answers);
      setPreparedPages({ questions: questionPages, answers: answerPages });
      dispatch({ type: "PROGRESS", phase: "extracting_questions" });
      const questionOutcomes = await mapWithConcurrency(questionPages, async (page): Promise<PageOutcome> => {
        try {
          const result = await analyzePreparedPage(page, "questions", undefined, controller.signal);
          return result.questions.length > 0 ? { result, warning: null } : { result, warning: `Question page ${page.pageIndex + 1}: OpenAI returned no visible questions after two extraction passes. Check that the page is a clear, upright scan and retry it.` };
        }
        catch (error) { return { result: null, warning: `Question page ${page.pageIndex + 1}: ${error instanceof Error ? error.message : "analysis failed"}` }; }
      });
      ensureCurrentRun();
      const extractedQuestions = questionOutcomes.flatMap((outcome) => outcome.result?.questions ?? []).map((question, ordinal) => ({ ...question, ordinal: ordinal + 1 }));
      dispatch({ type: "PROGRESS", phase: "extracting_answers" });
      const questionIndex = extractedQuestions.map(({ id, printedLabel }) => ({ id, printedLabel }));
      const answerOutcomes = await mapWithConcurrency(answerPages, async (page): Promise<PageOutcome> => {
        try { return { result: await analyzePreparedPage(page, "answers", questionIndex, controller.signal), warning: null }; }
        catch (error) { return { result: null, warning: `Answer page ${page.pageIndex + 1}: ${error instanceof Error ? error.message : "analysis failed"}` }; }
      });
      ensureCurrentRun();
      const extractedAnswers = answerOutcomes.flatMap((outcome) => outcome.result?.answerCandidates ?? []);
      const warnings = [...questionOutcomes, ...answerOutcomes].flatMap((outcome) => outcome.warning ? [outcome.warning] : outcome.result?.warnings ?? []);
      setFailedPages([
        ...questionOutcomes.flatMap((outcome, index) => outcome.warning ? [{ kind: "questions" as const, page: questionPages[index], message: outcome.warning }] : []),
        ...answerOutcomes.flatMap((outcome, index) => outcome.warning ? [{ kind: "answers" as const, page: answerPages[index], message: outcome.warning }] : []),
      ]);
      setWorkflowWarnings(warnings);
      if (extractedQuestions.length === 0) {
        setQuestions([]);
        setAnswerCandidates(extractedAnswers);
        setMappings([]);
        setGradeSummary(unavailableGrades([], "AI-estimated feedback is unavailable until at least one question page is recovered."));
        dispatch({ type: "ERROR", notice: "No questions could be extracted. Retry a failed question page without reprocessing the successful pages." });
        return;
      }
      dispatch({ type: "PROGRESS", phase: "mapping" });
      const mapped = await postJson<MappingResult>("/api/map", { questions: extractedQuestions, answerCandidates: extractedAnswers }, controller.signal);
      ensureCurrentRun();
      setQuestions(extractedQuestions);
      setAnswerCandidates(extractedAnswers);
      setMappings(mapped.mappings);
      setActiveQuestionId(extractedQuestions[0].id);
      setPageIndex(0);
      dispatch({ type: "PROGRESS", phase: "grading" });
      try {
        const grades = await postJson<GradeSummary>("/api/grade", { questions: extractedQuestions, answerCandidates: extractedAnswers, mappings: mapped.mappings }, controller.signal);
        ensureCurrentRun();
        setGradeSummary(grades);
      } catch {
        const message = "Mapping is ready, but AI-estimated feedback is temporarily unavailable. Retry grading after reviewing the mapping.";
        setGradeSummary(unavailableGrades(extractedQuestions, message));
        setWorkflowWarnings((current) => [message, ...current]);
      }
      dispatch({ type: "DONE" });
    } catch (error) {
      if (controller.signal.aborted || uploadController.current !== controller) {
        revokePreparedPageUrls(preparedQuestionPages);
        revokePreparedPageUrls(preparedAnswerPages);
        return;
      }
      dispatch({ type: "ERROR", notice: error instanceof Error ? error.message : "The assessment could not be processed. Your original files remain in this browser." });
    } finally {
      if (uploadController.current === controller) {
        uploadController.current = null;
        setIsUploading(false);
      }
    }
  }

  function moveUploadFile(kind: DocumentKind, index: number, direction: -1 | 1) {
    setUploads((current) => {
      const next = [...current[kind]];
      const destination = index + direction;
      if (destination < 0 || destination >= next.length) return current;
      [next[index], next[destination]] = [next[destination], next[index]];
      return { ...current, [kind]: next };
    });
  }

  async function retryFailedPage(failed: FailedPage) {
    setIsUploading(true);
    try {
      const questionIndex = questions.map(({ id, printedLabel }) => ({ id, printedLabel }));
      const response = await analyzePreparedPage(failed.page, failed.kind, failed.kind === "answers" ? questionIndex : undefined);
      const nextQuestions = failed.kind === "questions"
        ? [...questions.filter((question) => !question.sourceRegions.some((region) => region.pageIndex === failed.page.pageIndex)), ...response.questions]
          .map((question, ordinal) => ({ ...question, ordinal: ordinal + 1 }))
        : questions;
      const nextAnswers = failed.kind === "answers"
        ? [...answerCandidates.filter((answer) => !answer.regions.some((region) => region.pageIndex === failed.page.pageIndex)), ...response.answerCandidates]
        : answerCandidates;
      const mapped = await postJson<MappingResult>("/api/map", { questions: nextQuestions, answerCandidates: nextAnswers });
      setQuestions(nextQuestions);
      setAnswerCandidates(nextAnswers);
      setMappings(mapped.mappings);
      setFailedPages((current) => current.filter((item) => item.page.id !== failed.page.id));
      setWorkflowWarnings((current) => current.filter((warning) => warning !== failed.message));
      if (nextQuestions[0]) setActiveQuestionId(nextQuestions[0].id);
      try {
        const grades = await postJson<GradeSummary>("/api/grade", { questions: nextQuestions, answerCandidates: nextAnswers, mappings: mapped.mappings });
        setGradeSummary(grades);
      } catch {
        const message = "Mapping is ready, but AI-estimated feedback is temporarily unavailable. Retry grading after reviewing the mapping.";
        setGradeSummary(unavailableGrades(nextQuestions, message));
        setWorkflowWarnings((current) => [message, ...current]);
      }
      dispatch({ type: "DONE" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Retry failed.";
      setFailedPages((current) => current.map((item) => item.page.id === failed.page.id ? { ...item, message } : item));
    } finally {
      setIsUploading(false);
    }
  }

  function updateMapping(candidate: AnswerCandidate | null) {
    const nextMappings = mappings.map((mapping) => mapping.questionId === activeQuestion.id ? candidate ? assignAnswerMapping(activeQuestion.id, [candidate.id]) : clearAnswerMapping(activeQuestion.id) : mapping);
    setMappings(nextMappings);
    setGradeSummary((current) => ({
      ...current,
      grades: current.grades.map((grade) => grade.questionId === activeQuestion.id ? {
        ...grade,
        status: "unavailable",
        score: null,
        verdict: "not-gradable",
        feedback: "Mapping changed. Refresh AI-estimated feedback before using this grade.",
        confidence: "low",
        assumptions: ["The answer mapping changed after feedback was generated."],
      } : grade),
    }));
    if (!session.isSample) {
      void postJson<GradeSummary>("/api/grade", { questions, answerCandidates, mappings: nextMappings })
        .then(setGradeSummary)
        .catch(() => undefined);
    }
    setRegionCursor(0);
    if (candidate?.regions[0]) setPageIndex(candidate.regions[0].pageIndex);
  }

  function moveRegion(direction: 1 | -1) {
    if (!activeRegions.length) return;
    const next = (regionCursor + direction + activeRegions.length) % activeRegions.length;
    setRegionCursor(next);
    setPageIndex(activeRegions[next].pageIndex);
  }

  if (session.phase === "idle") {
    return <main className="app-shell upload-screen">
      <Topbar compact={false} />
      <section className="upload-hero" aria-labelledby="upload-title">
        <p className="eyebrow">Assessment mapping workspace</p>
        <h1 id="upload-title">Turn a stack of answers into a reviewable conversation.</h1>
        <p className="lede">Upload the question paper and one handwritten answer document. VedaAI keeps the originals in this browser session and highlights its answer matches on the source page.</p>
        <div className="privacy-note"><span aria-hidden="true">⌁</span> Files stay in browser memory. Refreshing this page clears the session.</div>
        <div className="upload-grid">
          <UploadCard kind="questions" title="Question paper" subtitle="The printed paper students answered" files={uploads.questions} error={uploadError.questions} inputRef={questionInput} onFiles={chooseFiles} onMoveFile={moveUploadFile} onClear={() => setUploads((current) => ({ ...current, questions: [] }))} />
          <UploadCard kind="answers" title="Student answer document" subtitle="One PDF or an ordered image group" files={uploads.answers} error={uploadError.answers} inputRef={answerInput} onFiles={chooseFiles} onMoveFile={moveUploadFile} onClear={() => setUploads((current) => ({ ...current, answers: [] }))} />
        </div>
        <div className="upload-actions">
          <button className="button button-primary" disabled={!isReady || isPending || isUploading} onClick={startUploadWorkflow}>{isPending || isUploading ? "Preparing…" : "Prepare & map documents"}</button>
          <button className="button button-secondary" onClick={startSample}>Explore precomputed sample <span aria-hidden="true">→</span></button>
        </div>
        <p className="helper">The sample is local, precomputed assessment data; it makes no AI request. Real extraction requires the server-only provider configuration described in the README.</p>
      </section>
      <section id="how-it-works" className="guide-section" aria-labelledby="how-it-works-title">
        <div className="guide-intro"><p className="section-label">A reviewable path</p><h2 id="how-it-works-title">From a stack of pages to a teacher’s decision.</h2><p>VedaAI handles preparation and association. You keep the source page in view, inspect each match, and make the final call.</p></div>
        <ol className="guide-steps">
          <li><span className="guide-index">01</span><div><h3>Prepare in the browser</h3><p>Choose one question paper and one answer document. Pages are oriented, compressed, and checked before analysis begins.</p></div></li>
          <li><span className="guide-index">02</span><div><h3>Find and connect</h3><p>Visible questions and answer blocks are extracted, then explicit labels are matched before any uncertain association is suggested.</p></div></li>
          <li><span className="guide-index">03</span><div><h3>Review against the page</h3><p>Select a question to see its source region, clear or reassign a match, and treat every grade as provisional feedback.</p></div></li>
        </ol>
      </section>
      <section id="privacy" className="privacy-section" aria-labelledby="privacy-title">
        <div className="privacy-header"><p className="section-label">Your data boundary</p><h2 id="privacy-title">Clear about what stays, what is processed, and what needs review.</h2><p>Use only documents you are authorized to process. VedaAI is designed to support a teacher’s review, not replace it.</p></div>
        <dl className="privacy-ledger">
          <div><dt>Stays in this browser</dt><dd>Original uploads and the active session. Refreshing the page clears local session state.</dd></div>
          <div><dt>Sent in live mode</dt><dd>Prepared, compressed page images are sent to the configured OpenAI service for extraction and provisional feedback.</dd></div>
          <div><dt>Needs a human check</dt><dd>Every highlighted region, uncertain mapping, and AI-estimated grade before it is used in any assessment decision.</dd></div>
        </dl>
        <p className="privacy-footnote">The local sample never sends a provider request. Do not use real student work without the appropriate consent, retention policy, and institutional approval.</p>
      </section>
    </main>;
  }

  if (session.phase === "error") {
    return <main className="app-shell processing-screen"><Topbar compact /><section className="processing-card" aria-live="assertive"><p className="eyebrow">Session paused</p><h1>We did not process those files.</h1><p>{session.notice}</p>{workflowWarnings[0] && <p className="processing-warning">{workflowWarnings[0]}</p>}{failedPages.filter((failed) => failed.kind === "questions").map((failed) => <button className="button button-secondary" key={failed.page.id} disabled={isUploading} onClick={() => retryFailedPage(failed)}>Retry question page {failed.page.pageIndex + 1}</button>)}<button className="button button-secondary" onClick={resetSession}>Return to upload</button></section></main>;
  }
  if (session.phase !== "complete") {
    const detail = phaseDetails[session.phase];
    return <main className="app-shell processing-screen"><Topbar compact /><section className="processing-card" aria-live="polite"><div className="processing-mark" aria-hidden="true"><span>✦</span><i>✦</i><b>✦</b></div><p className="eyebrow">{session.isSample ? "Loading sample assessment" : "Preparing private browser session"}</p><h1>{detail.copy}</h1><div className="progress" role="progressbar" aria-label="Assessment processing progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={detail.progress}><span style={{ width: `${detail.progress}%` }} /></div><p className="processing-detail">{detail.progress}% complete · successful pages remain available if a later page needs retrying.</p>{!session.isSample && <button className="button button-secondary" onClick={resetSession}>Cancel processing</button>}</section></main>;
  }

  if (!activeQuestion) {
    return <main className="app-shell processing-screen"><Topbar compact /><section className="processing-card" aria-live="assertive"><p className="eyebrow">Session paused</p><h1>We need one extracted question to open the workspace.</h1><p>Retry a failed question page or return to upload and replace the document.</p><button className="button button-secondary" onClick={resetSession}>Return to upload</button></section></main>;
  }
  const activeMapping = mappings.find((mapping) => mapping.questionId === activeQuestion.id) ?? clearAnswerMapping(activeQuestion.id);
  const activeAnswers = answerCandidates.filter((candidate) => activeMapping.answerCandidateIds.includes(candidate.id));
  const activeRegions = activeAnswers.flatMap((candidate) => candidate.regions);
  const currentGrade = gradeSummary.grades.find((grade) => grade.questionId === activeQuestion.id);
  const workspaceStyle = { "--question-pane-width": `${paneWidths.questions}px`, "--detail-pane-width": `${paneWidths.details}px` } as CSSProperties;
  return <main className="workspace-shell">
    <Topbar compact />
    <aside className="rail" aria-label="Workspace navigation"><div className="rail-brand">V</div><button aria-label="Mapping workspace" className="rail-button rail-active">⌘</button><button aria-label="Upload another assessment" className="rail-button" onClick={resetSession}>＋</button></aside>
    <header className="workspace-header"><div><span className="sample-badge">{session.isSample ? "Precomputed sample" : "Live document analysis"}</span><h1>{session.isSample ? "Physics · Term assessment" : "Uploaded assessment"}</h1></div><div className="header-metrics"><span>{mappings.filter((mapping) => mapping.status === "answered").length}/{questions.length} mapped</span><button className="quiet-button" onClick={resetSession}>New assessment</button></div></header>
    <div className="mobile-tabs" role="tablist" aria-label="Mapping panes"><button role="tab" aria-selected={tab === "questions"} onClick={() => setTab("questions")}>Questions</button><button role="tab" aria-selected={tab === "answers"} onClick={() => setTab("answers")}>Answer sheet</button></div>
    <section className="workspace" style={workspaceStyle}>
      <QuestionPane questions={questions} mappings={mappings} unmatched={unmatchedAnswers} warnings={workflowWarnings} activeId={activeQuestion.id} onSelect={selectQuestion} onResize={(amount) => resizePane("questions", amount)} paneWidth={paneWidths.questions} visible={tab === "questions"} />
      <section className={`viewer-pane ${tab === "answers" ? "mobile-visible" : ""}`} aria-label="Answer page viewer">
        <div className="viewer-toolbar"><div><strong>Answer sheet</strong><span>Page {pageIndex + 1} of {answerPageCount}</span></div><div className="toolbar-controls"><button onClick={() => setPageIndex((pageIndex + answerPageCount - 1) % answerPageCount)} aria-label="Previous page">←</button><button onClick={() => setPageIndex((pageIndex + 1) % answerPageCount)} aria-label="Next page">→</button><button onClick={() => setZoom((value) => Math.max(80, value - 10))} aria-label="Zoom out">−</button><span>{zoom}%</span><button onClick={() => setZoom((value) => Math.min(125, value + 10))} aria-label="Zoom in">＋</button></div></div>
        <div className="paper-stage">{session.isSample ? <AnswerPaper pageIndex={pageIndex} regions={activeRegions} zoom={zoom} /> : currentAnswerPage ? <PreparedAnswerPage page={currentAnswerPage} regions={activeRegions} zoom={zoom} /> : <p className="viewer-empty">No answer-page preview is available.</p>}</div>
        <div className="region-bar"><button onClick={() => moveRegion(-1)} disabled={activeRegions.length < 2}>← Previous region</button><span>{activeRegions.length ? `Region ${regionCursor + 1} of ${activeRegions.length}` : "No answer region"}</span><button onClick={() => moveRegion(1)} disabled={activeRegions.length < 2}>Next region →</button></div>
      </section>
      <aside className="detail-pane" aria-label="Selected question details"><PaneSplitter label="Resize question details pane" value={paneWidths.details} onAdjust={(amount) => resizePane("details", amount)} /><div className="detail-kicker"><span>{activeQuestion.printedLabel}</span><StatusBadge mapping={activeMapping} /></div><h2>{activeQuestion.text}</h2><p className="question-stem">{activeQuestion.sharedStem}</p><div className="grade-card"><span>AI-estimated feedback</span><strong>{currentGrade?.score ?? "—"}{currentGrade?.maxScore ? ` / ${currentGrade.maxScore}` : ""}</strong><p>{currentGrade?.feedback}</p></div><div className="mapping-card"><div><strong>Mapped answer</strong><span>{activeAnswers.length ? activeAnswers.map((answer) => answer.printedLabel).join(", ") : "No answer selected"}</span></div><select aria-label="Assign an extracted answer" value={activeAnswers[0]?.id ?? ""} onChange={(event) => updateMapping(answerCandidates.find((answer) => answer.id === event.target.value) ?? null)}><option value="">Mark unanswered</option>{answerCandidates.map((answer) => <option key={answer.id} value={answer.id}>{answer.printedLabel ?? "Unlabelled response"}</option>)}</select><button className="text-button" onClick={() => updateMapping(null)}>Clear mapping</button></div>{failedPages.length > 0 && <div className="review-notice"><strong>Retry failed pages</strong>{failedPages.map((failed) => <button className="text-button" key={failed.page.id} disabled={isUploading} onClick={() => retryFailedPage(failed)}>Retry {failed.kind} page {failed.page.pageIndex + 1}</button>)}</div>}{workflowWarnings.length > 0 && <div className="review-notice"><strong>Page review needed</strong><p>{workflowWarnings[0]}{workflowWarnings.length > 1 ? ` +${workflowWarnings.length - 1} more` : ""}</p></div>}<div className="review-notice"><strong>Review before use</strong><p>Feedback is provisional because no answer key or rubric was supplied.</p></div><button className="return-button" onClick={() => setTab("questions")}>← Return to questions</button></aside>
    </section>
  </main>;
}

function UploadCard({ kind, title, subtitle, files, error, inputRef, onFiles, onMoveFile, onClear }: { kind: DocumentKind; title: string; subtitle: string; files: File[]; error: string | null; inputRef: React.RefObject<HTMLInputElement | null>; onFiles: (kind: DocumentKind, files: File[]) => void | Promise<void>; onMoveFile: (kind: DocumentKind, index: number, direction: -1 | 1) => void; onClear: () => void }) {
  const onDrop = (event: React.DragEvent<HTMLDivElement>) => { event.preventDefault(); onFiles(kind, Array.from(event.dataTransfer.files)); };
  const inputId = `${kind}-files`;
  return <div className={`upload-card ${files.length ? "is-filled" : ""}`} onDragOver={(event) => event.preventDefault()} onDrop={onDrop}><label className="sr-only" htmlFor={inputId}>{title} files</label><input id={inputId} ref={inputRef} className="sr-only" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" multiple onChange={(event) => onFiles(kind, Array.from(event.target.files ?? []))} /><div className="upload-icon" aria-hidden="true">{kind === "questions" ? "▤" : "✎"}</div><h2>{title}</h2><p>{subtitle}</p>{files.length ? <><div className="file-pill"><span>{fileSummary(files)}</span><button onClick={onClear} aria-label={`Remove ${title}`}>×</button></div>{files.length > 1 && <ol className="file-order" aria-label={`${title} file order`}>{files.map((file, index) => <li key={`${file.name}-${index}`}><span>{index + 1}. {file.name}</span><button onClick={() => onMoveFile(kind, index, -1)} disabled={index === 0} aria-label={`Move ${file.name} earlier`}>↑</button><button onClick={() => onMoveFile(kind, index, 1)} disabled={index === files.length - 1} aria-label={`Move ${file.name} later`}>↓</button></li>)}</ol>}</> : <button className="drop-target" onClick={() => inputRef.current?.click()}>Drop files here <span>or browse</span></button>}<small>PDF, JPEG, PNG, WebP · max 10 MB · 20 pages</small>{error && <p className="form-error" role="alert">{error}</p>}</div>;
}

function Topbar({ compact }: { compact: boolean }) { return <header className={`topbar ${compact ? "compact" : ""}`}><Link className="brand" href="/" aria-label="VedaAI home"><span>V</span> VedaAI</Link>{!compact && <nav><a href="#how-it-works">How it works</a><a href="#privacy">Privacy</a></nav>}<div className="topbar-right"><span className="top-status">Assessment review</span><span className="avatar" aria-hidden="true">SK</span></div></header>; }

function PaneSplitter({ label, value, onAdjust }: { label: string; value: number; onAdjust: (amount: number) => void }) { return <div className="pane-splitter" role="separator" tabIndex={0} aria-label={label} aria-orientation="vertical" aria-valuemin={260} aria-valuemax={460} aria-valuenow={value} onKeyDown={(event) => { if (event.key === "ArrowLeft") { event.preventDefault(); onAdjust(-20); } if (event.key === "ArrowRight") { event.preventDefault(); onAdjust(20); } }} />; }

function QuestionPane({ questions, mappings, unmatched, warnings, activeId, onSelect, onResize, paneWidth, visible }: { questions: Question[]; mappings: AnswerMapping[]; unmatched: AnswerCandidate[]; warnings: string[]; activeId: string; onSelect: (question: Question) => void; onResize: (amount: number) => void; paneWidth: number; visible: boolean }) { return <aside className={`questions-pane ${visible ? "mobile-visible" : ""}`}><PaneSplitter label="Resize question list pane" value={paneWidth} onAdjust={onResize} /><div className="pane-title"><div><p className="eyebrow">Question paper</p><h2>{questions.length} extracted questions</h2></div><button aria-label="Question filters">☷</button></div>{warnings.length > 0 && <div className="pane-notice" role="status"><strong>Review needed</strong><span>{warnings[0]}{warnings.length > 1 ? ` +${warnings.length - 1} more` : ""}</span></div>}<div className="question-list">{questions.map((question) => { const mapping = mappings.find((item) => item.questionId === question.id) ?? clearAnswerMapping(question.id); return <button key={question.id} className={`question-row ${activeId === question.id ? "selected" : ""}`} onClick={() => onSelect(question)}><span className="question-number">{question.printedLabel}</span><span className="question-copy"><strong>{question.text}</strong><small>{question.maxMarks} marks</small></span><StatusBadge mapping={mapping} /></button>; })}</div>{unmatched.length > 0 && <div className="unmatched"><strong>Unmatched {unmatched.length === 1 ? "response" : "responses"}</strong>{unmatched.map((answer) => <span key={answer.id}>{answer.printedLabel ?? "Unlabelled"} · {answer.transcription.slice(0, 38)}{answer.transcription.length > 38 ? "…" : ""}</span>)}</div>}</aside>; }

function StatusBadge({ mapping }: { mapping: AnswerMapping }) { return <span className={`status-badge status-${mapping.status}`}>{mapping.status === "answered" ? "✓" : mapping.status === "needs-review" ? "!" : "—"}<span>{confidenceLabel(mapping)}</span></span>; }

function AnswerPaper({ pageIndex, regions, zoom }: { pageIndex: number; regions: NormalizedRegion[]; zoom: number }) { const lines = pageIndex === 0 ? ["11(b)  A closed circuit allows current to flow", "so the bulb receives energy and glows.", "1. Force is mass × acceleration.", "11(a) Using I = V / R, I get 2 A."] : pageIndex === 1 ? ["13.  [ray diagram]", "principal axis      focal point", "14. Water evaporates with heat, then", "condenses as clouds and falls as rain."] : ["14 continued", "Water collects and the cycle repeats.", "99. Additional working"];
  return <div className="paper" style={{ transform: `scale(${zoom / 100})` }}><div className="paper-header"><span>Student answer booklet</span><span>Page {pageIndex + 1}</span></div><div className="paper-rule" />{lines.map((line, index) => <p key={`${line}-${index}`} className={`handwriting handwriting-${index}`}>{line}</p>)}{pageIndex === 1 && <div className="diagram" aria-label="Hand-drawn ray diagram"><i /><b /><em /></div>}{regions.filter((region) => region.pageIndex === pageIndex).map((region, index) => <div key={`${region.pageIndex}-${index}`} className="answer-overlay" style={{ left: `${region.rect.x * 100}%`, top: `${region.rect.y * 100}%`, width: `${region.rect.width * 100}%`, height: `${region.rect.height * 100}%` }}><span>Mapped answer</span></div>)}</div>; }

/* Object URLs are session-local browser memory, so next/image cannot optimize them. */
function PreparedAnswerPage({ page, regions, zoom }: { page: PreparedPage; regions: NormalizedRegion[]; zoom: number }) {
  return <div className="prepared-paper" style={{ transform: `scale(${zoom / 100})` }}>
    {/* eslint-disable-next-line @next/next/no-img-element -- blob URLs are session-local and cannot use Next image optimization. */}
    <img className="prepared-page-image" src={page.previewUrl} alt={`Prepared answer document page ${page.pageIndex + 1}`} />
    {regions.filter((region) => region.pageIndex === page.pageIndex).map((region, index) => <div key={`${region.pageIndex}-${index}`} className="answer-overlay" style={{ left: `${region.rect.x * 100}%`, top: `${region.rect.y * 100}%`, width: `${region.rect.width * 100}%`, height: `${region.rect.height * 100}%` }}><span>Mapped answer</span></div>)}
  </div>;
}
