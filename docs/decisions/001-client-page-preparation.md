# ADR-001: Prepare document pages in the browser

## Status

Accepted — 2026-08-29

## Context

Assessment uploads may contain handwritten student material. Vercel function payload limits and the requirement not to persist originals rule out sending entire PDFs or a server-side upload store.

## Decision

Use browser-only PDF.js and Canvas preparation. Validate file signatures, render PDFs and normalize images to page images, compress each page under 3.5 MB, hash it, and submit a maximum of two pages concurrently. Keep original files and preview URLs in browser memory and revoke object URLs when replaced or reset.

## Consequences

- Server routes receive only bounded page images and typed metadata.
- OCR geometry is normalized against the exact rendered source dimensions.
- The browser bears PDF/image processing cost; low-powered devices may take longer.
- There is no persistence, recovery after refresh, or cross-device review session.
