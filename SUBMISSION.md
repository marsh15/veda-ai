# VedaAI submission gate

## Completed in this repository

- Next.js 16 application, responsive sample and real-upload workflows.
- Client-side PDF/image preparation, strict multipart boundary validation, Cloud Vision OCR, Gemini structured extraction, mapping, and nonblocking provisional grading adapters.
- Mapping conflict handling, manual reassignment/clearing, source-image overlays, keyboard-operable desktop pane splitters, mobile navigation, CI, unit coverage, and desktop/mobile Playwright tests.
- Nonblocking grading recovery, page-level extraction retry (including an all-question-page failure), cancellable in-progress uploads, and an axe-checked, labelled upload flow.

## Required external actions before submission

1. Create and restrict a Google Cloud Vision credential; enable billing, quota alerts, and `DOCUMENT_TEXT_DETECTION` access.
2. Create a Gemini API key, restrict it, set `GEMINI_MODEL=gemini-3.7-flash`, and add both secrets only in Vercel/project settings.
3. Set `ANALYSIS_MODE=fixture` only for the public demo. Omit it in the protected real-upload environment so live provider mode is selected.
4. Run anonymized live tests covering at least three handwriting styles, a skewed photo, PDF/image combinations, and multi-page answers. Verify overlays do not cover neighbouring answers.
5. Confirm the applicable school privacy, retention, consent, and data-processing requirements before sending student work to Google services.
6. Push `main` to the assignment GitHub repository, import it into Vercel, add the secrets, and wait for the included CI workflow and deployment to pass.
7. On the deployed URL, run the sample flow plus one authorized live assessment on desktop and mobile; attach screenshots and test results to the submission form.
8. Before enabling live mode publicly, place the API behind authentication or short-lived signed session tokens, CDN/WAF rate limits, request-size limits, spend caps, and provider-failure alerts. The repository has no account database by design, so these controls belong to the hosting/security layer.

## Commands

```bash
pnpm typegen
pnpm lint
pnpm typecheck
pnpm test:coverage
pnpm build
pnpm test:e2e
```
