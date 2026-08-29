# VedaAI assessment mapping

VedaAI is a privacy-minded Next.js workspace for reviewing handwritten assessment answers beside their printed questions. It includes a clearly labelled local sample so the core mapping interaction can be evaluated without provider keys.

## What works today

- Upload validation for one question document and one answer document (PDF, JPEG, PNG, WebP; 10 MB / 20-page logical-document limits).
- Fixture-backed extraction results containing printed subparts, out-of-order labels, an unanswered question, an unmatched response, a diagram, and an answer that continues onto another page.
- Explicit-label-first mapping, continuation handling, visible unmatched/unanswered states, manual reassignment and clearing.
- Normalized `[0,1]` source-page regions rendered as responsive overlays, with 80–125% zoom and next/previous region navigation.
- Responsive review workspace: desktop panes and mobile `Questions | Answer sheet` tabs.
- Strict Zod contracts and no-store API responses for `/api/health`, `/api/analyze-page`, `/api/map`, and `/api/grade`.

## Run locally

```bash
pnpm install
cp .env.example .env.local
pnpm dev
```

Then open `http://localhost:3000`. Choose **Explore precomputed sample** to exercise the complete review flow without sending a network request or needing credentials.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

## Architecture

Files stay in browser memory. The interactive app deliberately never posts originals to its route handlers. Page-level OCR and AI adapters are isolated behind the typed `POST /api/analyze-page` boundary, where production code should send compressed, individually validated page payloads and parse every provider response with the schemas in `src/domain/schemas.ts`.

The repository currently ships a deterministic mock adapter to make the sample testable without credentials. It is intentionally labelled in the UI and API; it is not presented as live OCR, Gemini extraction, or grading.

`src/domain/mapping.ts` resolves answers in this order: unique explicit label, labelled continuation, unambiguous high-confidence semantic candidate, then visible review/unmatched results. It does not overwrite an explicit match. `src/domain/grading.ts` returns provisional feedback only and never prevents mapping from completing.

## Provider configuration for production

Set server-only `GEMINI_API_KEY`, `GEMINI_MODEL`, and a least-privilege Google Cloud Vision credential in the deployment environment. Do not use `NEXT_PUBLIC_` names, log documents/OCR text/prompts, or enable live provider tests in CI. Add API restrictions, billing alerts, request payload caps, and privacy review before handling real student material.

`POST /api/analyze-page` accepts one prepared JPEG, PNG, or WebP page as multipart data. Required fields are `image`, `kind` (`questions` or `answers`), `pageIndex`, `pageCount`, `sourceWidth`, `sourceHeight`, and `sha256` (the lowercase SHA-256 of `image`); `questionIndex` is optional compact JSON of `{ id, printedLabel }` records for answer-page extraction. The route verifies the signature, size (4 MB), metadata, and hash before contacting a provider. It only returns fixture data when `ANALYSIS_MODE=fixture`; otherwise it is live only when both provider keys are configured, and reports a safe unavailable state when they are not.

Live extraction uses Cloud Vision `DOCUMENT_TEXT_DETECTION`, then Gemini's Interactions API with JSON `response_format` and validates the model output with Zod. Gemini's official structured-output and image-input references are [structured outputs](https://ai.google.dev/gemini-api/docs/structured-output), [image understanding](https://ai.google.dev/gemini-api/docs/image-understanding), and [the Interactions API](https://ai.google.dev/api/interactions-api-v1). Provider response text, OCR text, images, prompts, and keys are not logged by the application.

## Privacy and limits

This starter has no database, authentication, RAG, vector store, queue, or persistence. Refreshing clears the local session. The visible grade is explicitly “AI-estimated feedback” because no answer key or rubric is supplied. Live handwriting OCR and Gemini visual extraction are adapter integration work still required before a production deployment can process real documents.
