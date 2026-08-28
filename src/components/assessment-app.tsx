"use client";

import { useMemo, useReducer, useRef, useState, useTransition } from "react";
import Link from "next/link";

import { SAMPLE_ANSWER_PAGE_COUNT, sampleAnswerCandidates, sampleQuestions } from "@/domain/fixtures";
import { estimateGrades } from "@/domain/grading";
import { assignAnswerMapping, clearAnswerMapping, mapAnswers } from "@/domain/mapping";
import type { AnswerCandidate, AnswerMapping, NormalizedRegion, Question } from "@/domain/schemas";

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

const ACCEPTED_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

function validateFiles(files: File[]): string | null {
  if (files.length === 0) return "Choose a PDF or one or more ordered images.";
  if (files.length > 20) return "A logical document may contain at most 20 pages.";
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > MAX_DOCUMENT_BYTES) return "Each logical document must be 10 MB or smaller.";
  const invalid = files.find((file) => !ACCEPTED_TYPES.has(file.type));
  return invalid ? `${invalid.name} is not a supported PDF, JPEG, PNG, or WebP file.` : null;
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
  const [activeQuestionId, setActiveQuestionId] = useState(sampleQuestions[0].id);
  const [mappings, setMappings] = useState<AnswerMapping[]>(() => mapAnswers(sampleQuestions, sampleAnswerCandidates).mappings);
  const [pageIndex, setPageIndex] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [tab, setTab] = useState<Tab>("questions");
  const [regionCursor, setRegionCursor] = useState(0);
  const [isPending, startTransition] = useTransition();
  const questionInput = useRef<HTMLInputElement>(null);
  const answerInput = useRef<HTMLInputElement>(null);

  const activeQuestion = sampleQuestions.find((question) => question.id === activeQuestionId) ?? sampleQuestions[0];
  const activeMapping = mappings.find((mapping) => mapping.questionId === activeQuestion.id) ?? clearAnswerMapping(activeQuestion.id);
  const activeAnswers = sampleAnswerCandidates.filter((candidate) => activeMapping.answerCandidateIds.includes(candidate.id));
  const activeRegions = activeAnswers.flatMap((candidate) => candidate.regions);
  const unmatchedAnswers = sampleAnswerCandidates.filter((candidate) => !mappings.some((mapping) => mapping.answerCandidateIds.includes(candidate.id)));
  const gradeSummary = useMemo(() => estimateGrades({ questions: sampleQuestions, answerCandidates: sampleAnswerCandidates, mappings }), [mappings]);
  const isReady = uploads.questions.length > 0 && uploads.answers.length > 0;

  function selectQuestion(question: Question) {
    setActiveQuestionId(question.id);
    setRegionCursor(0);
    const mapping = mappings.find((item) => item.questionId === question.id);
    const region = mapping ? sampleAnswerCandidates.find((answer) => mapping.answerCandidateIds.includes(answer.id))?.regions[0] : undefined;
    if (region) setPageIndex(region.pageIndex);
    if (window.matchMedia("(max-width: 720px)").matches) setTab("answers");
  }

  function chooseFiles(kind: DocumentKind, files: File[]) {
    const error = validateFiles(files);
    setUploadError((current) => ({ ...current, [kind]: error }));
    if (!error) setUploads((current) => ({ ...current, [kind]: files }));
  }

  function startSample() {
    dispatch({ type: "START", sample: true });
    startTransition(() => {
      dispatch({ type: "PROGRESS", phase: "extracting_questions" });
      setMappings(mapAnswers(sampleQuestions, sampleAnswerCandidates).mappings);
      dispatch({ type: "PROGRESS", phase: "mapping" });
      dispatch({ type: "DONE" });
    });
  }

  async function startUploadWorkflow() {
    if (!isReady) return;
    dispatch({ type: "START", sample: false });
    try {
      const health = await fetch("/api/health", { cache: "no-store" }).then((response) => response.json() as Promise<{ providers: { visionConfigured: boolean; geminiConfigured: boolean } }>);
      if (!health.providers.visionConfigured || !health.providers.geminiConfigured) {
        dispatch({ type: "ERROR", notice: "Live extraction is not configured in this environment. Use the clearly labelled sample, or add the server-only Vision and Gemini credentials." });
        return;
      }
      dispatch({ type: "ERROR", notice: "Live document preparation is intentionally disabled until the provider adapter has been privacy-reviewed for this deployment." });
    } catch {
      dispatch({ type: "ERROR", notice: "Could not verify the live-extraction service. Your selected documents remain only in this browser." });
    }
  }

  function updateMapping(candidate: AnswerCandidate | null) {
    setMappings((current) => current.map((mapping) => mapping.questionId === activeQuestion.id ? candidate ? assignAnswerMapping(activeQuestion.id, [candidate.id]) : clearAnswerMapping(activeQuestion.id) : mapping));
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
          <UploadCard kind="questions" title="Question paper" subtitle="The printed paper students answered" files={uploads.questions} error={uploadError.questions} inputRef={questionInput} onFiles={chooseFiles} onClear={() => setUploads((current) => ({ ...current, questions: [] }))} />
          <UploadCard kind="answers" title="Student answer document" subtitle="One PDF or an ordered image group" files={uploads.answers} error={uploadError.answers} inputRef={answerInput} onFiles={chooseFiles} onClear={() => setUploads((current) => ({ ...current, answers: [] }))} />
        </div>
        <div className="upload-actions">
          <button className="button button-primary" disabled={!isReady || isPending} onClick={startUploadWorkflow}>{isPending ? "Preparing…" : "Prepare & map documents"}</button>
          <button className="button button-secondary" onClick={startSample}>Explore precomputed sample <span aria-hidden="true">→</span></button>
        </div>
        <p className="helper">The sample is local, precomputed assessment data; it makes no AI request. Real extraction requires the server-only provider configuration described in the README.</p>
      </section>
    </main>;
  }

  if (session.phase === "error") {
    return <main className="app-shell processing-screen"><Topbar compact /><section className="processing-card" aria-live="assertive"><p className="eyebrow">Session paused</p><h1>We did not process those files.</h1><p>{session.notice}</p><button className="button button-secondary" onClick={() => dispatch({ type: "RESET" })}>Return to upload</button></section></main>;
  }
  if (session.phase !== "complete") {
    const detail = phaseDetails[session.phase];
    return <main className="app-shell processing-screen"><Topbar compact /><section className="processing-card" aria-live="polite"><div className="spinner" /><p className="eyebrow">{session.isSample ? "Loading sample assessment" : "Preparing private browser session"}</p><h1>{detail.copy}</h1><div className="progress"><span style={{ width: `${detail.progress}%` }} /></div><p>{detail.progress}% · successful pages remain available if a later page needs retrying.</p></section></main>;
  }

  const currentGrade = gradeSummary.grades.find((grade) => grade.questionId === activeQuestion.id);
  return <main className="workspace-shell">
    <Topbar compact />
    <aside className="rail" aria-label="Workspace navigation"><div className="rail-brand">V</div><button aria-label="Mapping workspace" className="rail-button rail-active">⌘</button><button aria-label="Upload another assessment" className="rail-button" onClick={() => dispatch({ type: "RESET" })}>＋</button></aside>
    <header className="workspace-header"><div><span className="sample-badge">{session.isSample ? "Precomputed sample" : "Local document preview"}</span><h1>Physics · Term assessment</h1></div><div className="header-metrics"><span>{mappings.filter((mapping) => mapping.status === "answered").length}/{sampleQuestions.length} mapped</span><button className="quiet-button" onClick={() => dispatch({ type: "RESET" })}>New assessment</button></div></header>
    <div className="mobile-tabs" role="tablist" aria-label="Mapping panes"><button role="tab" aria-selected={tab === "questions"} onClick={() => setTab("questions")}>Questions</button><button role="tab" aria-selected={tab === "answers"} onClick={() => setTab("answers")}>Answer sheet</button></div>
    <section className="workspace">
      <QuestionPane questions={sampleQuestions} mappings={mappings} unmatched={unmatchedAnswers} activeId={activeQuestion.id} onSelect={selectQuestion} visible={tab === "questions"} />
      <section className={`viewer-pane ${tab === "answers" ? "mobile-visible" : ""}`} aria-label="Answer page viewer">
        <div className="viewer-toolbar"><div><strong>Answer sheet</strong><span>Page {pageIndex + 1} of {SAMPLE_ANSWER_PAGE_COUNT}</span></div><div className="toolbar-controls"><button onClick={() => setPageIndex((pageIndex + SAMPLE_ANSWER_PAGE_COUNT - 1) % SAMPLE_ANSWER_PAGE_COUNT)} aria-label="Previous page">←</button><button onClick={() => setPageIndex((pageIndex + 1) % SAMPLE_ANSWER_PAGE_COUNT)} aria-label="Next page">→</button><button onClick={() => setZoom((value) => Math.max(80, value - 10))} aria-label="Zoom out">−</button><span>{zoom}%</span><button onClick={() => setZoom((value) => Math.min(125, value + 10))} aria-label="Zoom in">＋</button></div></div>
        <div className="paper-stage"><AnswerPaper pageIndex={pageIndex} regions={activeRegions} zoom={zoom} /></div>
        <div className="region-bar"><button onClick={() => moveRegion(-1)} disabled={activeRegions.length < 2}>← Previous region</button><span>{activeRegions.length ? `Region ${regionCursor + 1} of ${activeRegions.length}` : "No answer region"}</span><button onClick={() => moveRegion(1)} disabled={activeRegions.length < 2}>Next region →</button></div>
      </section>
      <aside className="detail-pane" aria-label="Selected question details"><div className="detail-kicker"><span>{activeQuestion.printedLabel}</span><StatusBadge mapping={activeMapping} /></div><h2>{activeQuestion.text}</h2><p className="question-stem">{activeQuestion.sharedStem}</p><div className="grade-card"><span>AI-estimated feedback</span><strong>{currentGrade?.score ?? "—"}{currentGrade?.maxScore ? ` / ${currentGrade.maxScore}` : ""}</strong><p>{currentGrade?.feedback}</p></div><div className="mapping-card"><div><strong>Mapped answer</strong><span>{activeAnswers.length ? activeAnswers.map((answer) => answer.printedLabel).join(", ") : "No answer selected"}</span></div><select aria-label="Assign an extracted answer" value={activeAnswers[0]?.id ?? ""} onChange={(event) => updateMapping(sampleAnswerCandidates.find((answer) => answer.id === event.target.value) ?? null)}><option value="">Mark unanswered</option>{sampleAnswerCandidates.map((answer) => <option key={answer.id} value={answer.id}>{answer.printedLabel ?? "Unlabelled response"}</option>)}</select><button className="text-button" onClick={() => updateMapping(null)}>Clear mapping</button></div><div className="review-notice"><strong>Review before use</strong><p>Feedback is provisional because no answer key or rubric was supplied.</p></div><button className="return-button" onClick={() => setTab("questions")}>← Return to questions</button></aside>
    </section>
  </main>;
}

function UploadCard({ kind, title, subtitle, files, error, inputRef, onFiles, onClear }: { kind: DocumentKind; title: string; subtitle: string; files: File[]; error: string | null; inputRef: React.RefObject<HTMLInputElement | null>; onFiles: (kind: DocumentKind, files: File[]) => void; onClear: () => void }) {
  const onDrop = (event: React.DragEvent<HTMLDivElement>) => { event.preventDefault(); onFiles(kind, Array.from(event.dataTransfer.files)); };
  return <div className={`upload-card ${files.length ? "is-filled" : ""}`} onDragOver={(event) => event.preventDefault()} onDrop={onDrop}><input ref={inputRef} className="sr-only" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" multiple onChange={(event) => onFiles(kind, Array.from(event.target.files ?? []))} /><div className="upload-icon" aria-hidden="true">{kind === "questions" ? "▤" : "✎"}</div><h2>{title}</h2><p>{subtitle}</p>{files.length ? <div className="file-pill"><span>{fileSummary(files)}</span><button onClick={onClear} aria-label={`Remove ${title}`}>×</button></div> : <button className="drop-target" onClick={() => inputRef.current?.click()}>Drop files here <span>or browse</span></button>}<small>PDF, JPEG, PNG, WebP · max 10 MB · 20 pages</small>{error && <p className="form-error" role="alert">{error}</p>}</div>;
}

function Topbar({ compact }: { compact: boolean }) { return <header className={`topbar ${compact ? "compact" : ""}`}><Link className="brand" href="/" aria-label="VedaAI home"><span>V</span> VedaAI</Link>{!compact && <nav><a href="#how-it-works">How it works</a><a href="#privacy">Privacy</a></nav>}<div className="topbar-right"><span className="top-status">Assessment review</span><span className="avatar" aria-label="Teacher account">SK</span></div></header>; }

function QuestionPane({ questions, mappings, unmatched, activeId, onSelect, visible }: { questions: Question[]; mappings: AnswerMapping[]; unmatched: AnswerCandidate[]; activeId: string; onSelect: (question: Question) => void; visible: boolean }) { return <aside className={`questions-pane ${visible ? "mobile-visible" : ""}`}><div className="pane-title"><div><p className="eyebrow">Question paper</p><h2>{questions.length} extracted questions</h2></div><button aria-label="Question filters">☷</button></div><div className="question-list">{questions.map((question) => { const mapping = mappings.find((item) => item.questionId === question.id) ?? clearAnswerMapping(question.id); return <button key={question.id} className={`question-row ${activeId === question.id ? "selected" : ""}`} onClick={() => onSelect(question)}><span className="question-number">{question.printedLabel}</span><span className="question-copy"><strong>{question.text}</strong><small>{question.maxMarks} marks</small></span><StatusBadge mapping={mapping} /></button>; })}</div>{unmatched.length > 0 && <div className="unmatched"><strong>Unmatched {unmatched.length === 1 ? "response" : "responses"}</strong>{unmatched.map((answer) => <span key={answer.id}>{answer.printedLabel ?? "Unlabelled"} · {answer.transcription.slice(0, 38)}{answer.transcription.length > 38 ? "…" : ""}</span>)}</div>}</aside>; }

function StatusBadge({ mapping }: { mapping: AnswerMapping }) { return <span className={`status-badge status-${mapping.status}`}>{mapping.status === "answered" ? "✓" : mapping.status === "needs-review" ? "!" : "—"}<span>{confidenceLabel(mapping)}</span></span>; }

function AnswerPaper({ pageIndex, regions, zoom }: { pageIndex: number; regions: NormalizedRegion[]; zoom: number }) { const lines = pageIndex === 0 ? ["11(b)  A closed circuit allows current to flow", "so the bulb receives energy and glows.", "1. Force is mass × acceleration.", "11(a) Using I = V / R, I get 2 A."] : pageIndex === 1 ? ["13.  [ray diagram]", "principal axis      focal point", "14. Water evaporates with heat, then", "condenses as clouds and falls as rain."] : ["14 continued", "Water collects and the cycle repeats.", "99. Additional working"];
  return <div className="paper" style={{ transform: `scale(${zoom / 100})` }}><div className="paper-header"><span>Student answer booklet</span><span>Page {pageIndex + 1}</span></div><div className="paper-rule" />{lines.map((line, index) => <p key={`${line}-${index}`} className={`handwriting handwriting-${index}`}>{line}</p>)}{pageIndex === 1 && <div className="diagram" aria-label="Hand-drawn ray diagram"><i /><b /><em /></div>}{regions.filter((region) => region.pageIndex === pageIndex).map((region, index) => <div key={`${region.pageIndex}-${index}`} className="answer-overlay" style={{ left: `${region.rect.x * 100}%`, top: `${region.rect.y * 100}%`, width: `${region.rect.width * 100}%`, height: `${region.rect.height * 100}%` }}><span>Mapped answer</span></div>)}</div>; }
