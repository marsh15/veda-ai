# VedaAI assessment mapping

VedaAI is a privacy-minded pnpm monorepo for reviewing handwritten assessment answers beside their printed questions. It includes a clearly labelled local sample so the core mapping interaction can be evaluated without provider keys.

## What works today

- Browser-only preparation for PDFs and image groups: magic-byte validation, JPEG orientation correction, PDF.js rasterization, compression below 3.5 MB, SHA-256, concurrency-two processing, ordered image controls, and object-URL cleanup.
- Fixture-backed extraction results containing printed subparts, out-of-order labels, an unanswered question, an unmatched response, a diagram, and an answer that continues onto another page.
- Explicit-label-first mapping, continuation handling, visible unmatched/unanswered states, manual reassignment and clearing.
- Normalized `[0,1]` source-page regions rendered as responsive overlays, with 80–125% zoom and next/previous region navigation.
- Responsive review workspace: desktop panes and mobile `Questions | Answer sheet` tabs.
- Strict Zod contracts and no-store API responses for `/api/health`, `/api/analyze-page`, `/api/map`, and `/api/grade`.

## Run locally

```bash
pnpm install
cp apps/web/.env.example apps/web/.env.local
pnpm dev
```

Then open `http://localhost:3000`. Choose **Explore precomputed sample** to exercise the complete review flow without sending a network request or needing credentials.

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

## Repository layout

- `apps/web` — the Next.js web application, API routes, browser preparation, and end-to-end tests.
- `packages/core` — reusable assessment schemas, fixtures, mapping, and grading logic.
- `docs` — architecture decisions and project documentation.

The root scripts delegate to the web app, so the commands above remain the same from the repository root. For Vercel, set the project Root Directory to `apps/web` and keep the pnpm workspace lockfile at the repository root.

## Architecture

Original documents stay in browser memory. The interactive app prepares compressed, individually validated page images client-side and posts those pages—not the original files—to the typed `POST /api/analyze-page` boundary. Every provider response is parsed with schemas in `packages/core/src/schemas.ts`.

The repository currently ships a deterministic mock adapter to make the sample testable without credentials. It is intentionally labelled in the UI and API; it is not presented as live OpenAI extraction or grading.

`packages/core/src/mapping.ts` resolves answers in this order: unique explicit label, labelled continuation, unambiguous high-confidence semantic candidate, then visible review/unmatched results. It does not overwrite an explicit match. `packages/core/src/grading.ts` returns provisional feedback only and never prevents mapping from completing.

## Provider configuration for production

Set server-only `OPENAI_API_KEY` and optionally `OPENAI_MODEL=gpt-5.4-mini` in the deployment environment. OpenAI is required for live extraction, semantic reconciliation, and provisional grading. The app sends each prepared page to the OpenAI Responses API as an image input, requests schema-constrained output, validates it with Zod, and retries one malformed result. Do not use `NEXT_PUBLIC_` names, log page images or prompts, or enable live provider tests in CI. Add authentication, rate limits, spend controls, and privacy review before handling real student material.

`POST /api/analyze-page` accepts one prepared JPEG, PNG, or WebP page as multipart data. Required fields are `image`, `kind` (`questions` or `answers`), `pageIndex`, `pageCount`, `sourceWidth`, `sourceHeight`, and `sha256` (the lowercase SHA-256 of `image`); `questionIndex` is optional compact JSON of `{ id, printedLabel }` records for answer-page extraction. The route verifies the signature, size (4 MB), metadata, and hash before contacting a provider. It only returns fixture data when `ANALYSIS_MODE=fixture`; otherwise live analysis requires OpenAI and reports a safe unavailable state when `OPENAI_API_KEY` is absent.

Live extraction uses the [OpenAI Responses API](https://platform.openai.com/docs/quickstart/make-your-first-api-request) with image input and JSON Schema output, then validates the result with Zod. It produces padded visual rectangles rather than word-level OCR polygons, so teachers must review every live overlay. Provider response text, images, prompts, and keys are not logged by the application.

## Privacy and limits

This application has no database, authentication, RAG, vector store, queue, or persistence. Refreshing clears the local session. The visible grade is explicitly “AI-estimated feedback” because no answer key or rubric is supplied. Before handling real student material, complete the external production checks in [SUBMISSION.md](SUBMISSION.md).
