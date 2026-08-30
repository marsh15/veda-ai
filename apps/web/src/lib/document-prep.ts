/**
 * Browser-only preparation for assessment scans.
 *
 * Keep this module behind a Client Component boundary. PDF.js is dynamically
 * imported inside `prepareDocument`, so it is neither evaluated during SSR nor
 * added to the initial application bundle.
 */

export const SUPPORTED_DOCUMENT_MIME_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type SupportedDocumentMimeType = (typeof SUPPORTED_DOCUMENT_MIME_TYPES)[number];
export type PreparedPageMimeType = "image/jpeg" | "image/png";
export type DocumentInputKind = "pdf" | "image";

export interface DocumentPreparationOptions {
  /** Maximum input files, before PDF pages are expanded. */
  maxFiles?: number;
  /** Maximum rendered pages across all uploaded PDFs and images. */
  maxPages?: number;
  /** Reject an individual source file larger than this value. */
  maxSourceFileBytes?: number;
  /** Reject a selection whose combined source files exceed this value. */
  maxTotalSourceBytes?: number;
  /** Reject a decoded source image above this many pixels before canvas work. */
  maxSourceImagePixels?: number;
  /** Never allocate a preparation canvas above this many pixels. */
  maxCanvasPixels?: number;
  /** A prepared page is recompressed until it is no larger than this value. */
  maxPreparedPageBytes?: number;
  /** Image/PDF render target for the longest edge. Images are never upscaled. */
  targetLongEdge?: number;
}

export interface DocumentValidationIssue {
  fileName: string;
  code:
    | "empty-file"
    | "too-many-files"
    | "file-too-large"
    | "selection-too-large"
    | "unsupported-file"
    | "mime-mismatch"
    | "mixed-document-kinds"
    | "missing-browser-api";
  message: string;
}

export interface ValidatedDocumentFile {
  file: File;
  mimeType: SupportedDocumentMimeType;
  kind: DocumentInputKind;
}

export interface DocumentValidationResult {
  files: ValidatedDocumentFile[];
  issues: DocumentValidationIssue[];
  valid: boolean;
}

/** A browser-local image payload ready to submit as multipart form-data. */
export interface PreparedPage {
  id: string;
  /** Original file name, including the PDF source name when applicable. */
  sourceFileName: string;
  sourceKind: DocumentInputKind;
  /** The exact file/blob to append to FormData. */
  file: File;
  blob: Blob;
  mimeType: PreparedPageMimeType;
  width: number;
  height: number;
  pageIndex: number;
  pageCount: number;
  sha256: string;
  /** Temporary object URL. Call `revokePreparedPageUrls` when replacing pages. */
  previewUrl: string;
}

/** Alias used by API callers that prefer payload-oriented naming. */
export type PagePayload = PreparedPage;

export class DocumentPreparationError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "validation"
      | "page-limit"
      | "pdf-password"
      | "pdf-render"
      | "image-decode"
      | "image-compress"
      | "browser-api",
  ) {
    super(message);
    this.name = "DocumentPreparationError";
  }
}

const DEFAULT_OPTIONS: Required<DocumentPreparationOptions> = {
  maxFiles: 20,
  maxPages: 20,
  maxSourceFileBytes: 10 * 1024 * 1024,
  maxTotalSourceBytes: 10 * 1024 * 1024,
  maxSourceImagePixels: 40_000_000,
  maxCanvasPixels: 4_000_000,
  maxPreparedPageBytes: Math.floor(3.5 * 1024 * 1024),
  targetLongEdge: 2000,
};

const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function optionsWithDefaults(options?: DocumentPreparationOptions): Required<DocumentPreparationOptions> {
  return { ...DEFAULT_OPTIONS, ...options };
}

function hasPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return prefix.every((byte, index) => bytes[index] === byte);
}

/** Determine a trusted file kind from the file header, never a name extension. */
export function sniffDocumentMimeType(bytes: Uint8Array): SupportedDocumentMimeType | null {
  if (hasPrefix(bytes, PDF_SIGNATURE)) return "application/pdf";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (hasPrefix(bytes, PNG_SIGNATURE)) return "image/png";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

async function readHeader(file: Blob, byteCount = 32): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(0, byteCount).arrayBuffer());
}

function kindForMimeType(mimeType: SupportedDocumentMimeType): DocumentInputKind {
  return mimeType === "application/pdf" ? "pdf" : "image";
}

/**
 * Validates a selection without decoding/rendering it. It accepts an empty
 * browser-provided MIME type but rejects any populated MIME type that conflicts
 * with the actual magic bytes.
 */
export async function validateDocumentFiles(
  inputFiles: readonly File[] | FileList,
  options?: DocumentPreparationOptions,
): Promise<DocumentValidationResult> {
  const config = optionsWithDefaults(options);
  const files = Array.from(inputFiles);
  const issues: DocumentValidationIssue[] = [];
  const validFiles: ValidatedDocumentFile[] = [];

  if (files.length > config.maxFiles) {
    issues.push({
      fileName: "selection",
      code: "too-many-files",
      message: `Select at most ${config.maxFiles} files at a time.`,
    });
  }

  const totalBytes = files.reduce((total, file) => total + file.size, 0);
  if (totalBytes > config.maxTotalSourceBytes) {
    issues.push({
      fileName: "selection",
      code: "selection-too-large",
      message: `A document selection must be ${formatBytes(config.maxTotalSourceBytes)} or smaller.`,
    });
  }

  for (const file of files.slice(0, config.maxFiles)) {
    if (file.size === 0) {
      issues.push({ fileName: file.name, code: "empty-file", message: "The file is empty." });
      continue;
    }
    if (file.size > config.maxSourceFileBytes) {
      issues.push({
        fileName: file.name,
        code: "file-too-large",
        message: `Files must be ${formatBytes(config.maxSourceFileBytes)} or smaller.`,
      });
      continue;
    }

    const mimeType = sniffDocumentMimeType(await readHeader(file));
    if (!mimeType) {
      issues.push({
        fileName: file.name,
        code: "unsupported-file",
        message: "Use a PDF, JPEG, PNG, or WebP image.",
      });
      continue;
    }
    if (file.type && file.type !== mimeType) {
      issues.push({
        fileName: file.name,
        code: "mime-mismatch",
        message: `The file is labeled ${file.type}, but its contents are ${mimeType}.`,
      });
      continue;
    }
    validFiles.push({ file, mimeType, kind: kindForMimeType(mimeType) });
  }

  const pdfs = validFiles.filter((entry) => entry.kind === "pdf");
  if (pdfs.length > 0 && validFiles.length > 1) {
    issues.push({
      fileName: "selection",
      code: "mixed-document-kinds",
      message: "Upload exactly one PDF, or an ordered group of images — not both.",
    });
  }

  return { files: validFiles, issues, valid: issues.length === 0 };
}

/** Fail closed before allocating a canvas for a decoded or rendered raster. */
export function assertRasterDimensions(
  width: number,
  height: number,
  maxPixels: number,
  label: string,
  code: DocumentPreparationError["code"] = "image-decode",
): void {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || !Number.isSafeInteger(maxPixels) || maxPixels < 1 || width > Math.floor(maxPixels / height)) {
    throw new DocumentPreparationError(`${label} exceeds the allowed decoded pixel limit.`, code);
  }
}

/** SHA-256 hash represented as 64 lower-case hexadecimal characters. */
export async function sha256(blob: Blob): Promise<string> {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.subtle) {
    throw new DocumentPreparationError("Web Crypto is unavailable in this browser.", "browser-api");
  }
  const digest = await cryptoApi.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Runs at most `limit` jobs concurrently while preserving the original order. */
export async function mapWithConcurrency<T, Result>(
  items: readonly T[],
  mapper: (item: T, index: number) => Promise<Result>,
  limit = 2,
): Promise<Result[]> {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("Concurrency must be at least one.");
  const results = new Array<Result>(items.length);
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Revoke every temporary preview URL produced by `prepareDocument`. Safe to repeat. */
export function revokePreparedPageUrls(pages: readonly Pick<PreparedPage, "previewUrl">[]): void {
  if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
  for (const page of pages) URL.revokeObjectURL(page.previewUrl);
}

/** Convenience cleanup helper for React effects and replacement flows. */
export function createPreparedPageUrlCleanup(pages: readonly Pick<PreparedPage, "previewUrl">[]): () => void {
  return () => revokePreparedPageUrls(pages);
}

/**
 * Prepares files into JPEG page images suitable for multipart upload.
 * This must only run from a Client Component event handler: it touches Canvas,
 * File, URL, and (for PDFs) dynamically loaded PDF.js browser code.
 */
export async function prepareDocument(
  inputFiles: readonly File[] | FileList,
  options?: DocumentPreparationOptions,
): Promise<PreparedPage[]> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    throw new DocumentPreparationError("Document preparation can only run in a browser.", "browser-api");
  }

  const config = optionsWithDefaults(options);
  const validation = await validateDocumentFiles(inputFiles, config);
  if (!validation.valid) {
    throw new DocumentPreparationError(validation.issues.map((issue) => issue.message).join(" "), "validation");
  }

  const batches = await mapWithConcurrency(validation.files, async (entry) => {
    if (entry.kind === "pdf") return preparePdf(entry, config);
    return [await prepareImage(entry, config)];
  });
  const flattened = batches.flat();
  if (flattened.length > config.maxPages) {
    revokePreparedPageUrls(flattened);
    throw new DocumentPreparationError(`A document can contain at most ${config.maxPages} pages.`, "page-limit");
  }

  return flattened.map((page, pageIndex) => ({
    ...page,
    id: `${page.sha256}:${pageIndex}`,
    pageIndex,
    pageCount: flattened.length,
  }));
}

type CanvasLike = HTMLCanvasElement | OffscreenCanvas;
type CanvasContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface PendingPreparedPage {
  sourceFileName: string;
  sourceKind: DocumentInputKind;
  file: File;
  blob: Blob;
  mimeType: PreparedPageMimeType;
  width: number;
  height: number;
  sha256: string;
  previewUrl: string;
}

async function prepareImage(
  entry: ValidatedDocumentFile,
  config: Required<DocumentPreparationOptions>,
): Promise<PendingPreparedPage> {
  const orientation = entry.mimeType === "image/jpeg" ? await readJpegExifOrientation(entry.file) : 1;
  const decoded = await decodeImage(entry.file);
  try {
    const sourceWidth = decoded.width;
    const sourceHeight = decoded.height;
    assertRasterDimensions(sourceWidth, sourceHeight, config.maxSourceImagePixels, "The source image");
    const rotated = orientation >= 5 && orientation <= 8;
    const orientedWidth = rotated ? sourceHeight : sourceWidth;
    const orientedHeight = rotated ? sourceWidth : sourceHeight;
    const { width, height } = dimensionsForLongEdge(orientedWidth, orientedHeight, config.targetLongEdge);
    assertRasterDimensions(width, height, config.maxCanvasPixels, "The prepared image");
    const canvas = createCanvas(width, height);
    const context = getCanvasContext(canvas);
    drawOrientedImage(context, decoded.source, sourceWidth, sourceHeight, width, height, orientation);
    return pendingPageFromCanvas(canvas, entry.file.name, "image", config);
  } catch (error) {
    if (error instanceof DocumentPreparationError) throw error;
    throw new DocumentPreparationError(`Could not prepare ${entry.file.name}.`, "image-decode");
  } finally {
    decoded.dispose();
  }
}

interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  dispose: () => void;
}

async function decodeImage(file: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "none" });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, dispose: () => bitmap.close() };
    } catch {
      // Some browsers lack imageOrientation support. The HTMLImageElement path
      // still decodes normal images and the JPEG transform below handles EXIF.
    }
  }
  const objectUrl = URL.createObjectURL(file);
  const image = new Image();
  try {
    image.decoding = "async";
    image.src = objectUrl;
    await image.decode();
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, dispose: () => URL.revokeObjectURL(objectUrl) };
  } catch {
    URL.revokeObjectURL(objectUrl);
    throw new DocumentPreparationError("The image could not be decoded.", "image-decode");
  }
}

async function preparePdf(
  entry: ValidatedDocumentFile,
  config: Required<DocumentPreparationOptions>,
): Promise<PendingPreparedPage[]> {
  const pdfjs = await loadPdfJs();
  let pdf: PdfDocumentProxy | undefined;
  let loadingTask: PdfLoadingTask | undefined;
  try {
    loadingTask = pdfjs.getDocument({ data: new Uint8Array(await entry.file.arrayBuffer()) });
    pdf = await loadingTask.promise;
    if (pdf.numPages > config.maxPages) {
      throw new DocumentPreparationError(`A document can contain at most ${config.maxPages} pages.`, "page-limit");
    }
    const pages = await mapWithConcurrency(Array.from({ length: pdf.numPages }, (_, index) => index + 1), async (pageNumber) => {
      const page = await pdf!.getPage(pageNumber);
      const initialViewport = page.getViewport({ scale: 1 });
      if (!Number.isFinite(initialViewport.width) || !Number.isFinite(initialViewport.height) || initialViewport.width <= 0 || initialViewport.height <= 0) {
        throw new DocumentPreparationError("The PDF page has invalid dimensions.", "pdf-render");
      }
      const scale = config.targetLongEdge / Math.max(initialViewport.width, initialViewport.height);
      const viewport = page.getViewport({ scale });
      const width = Math.max(1, Math.round(viewport.width));
      const height = Math.max(1, Math.round(viewport.height));
      assertRasterDimensions(width, height, config.maxCanvasPixels, "The rendered PDF page", "pdf-render");
      const canvas = createCanvas(width, height);
      const context = getCanvasContext(canvas);
      await page.render({ canvasContext: context, viewport }).promise;
      page.cleanup();
      return pendingPageFromCanvas(canvas, entry.file.name, "pdf", config);
    });
    return pages;
  } catch (error) {
    const message = error instanceof Error ? error.message : "The PDF could not be rendered.";
    if (error instanceof DocumentPreparationError) throw error;
    if (/password/i.test(message)) throw new DocumentPreparationError("Password-protected PDFs are not supported.", "pdf-password");
    throw new DocumentPreparationError(`Could not render ${entry.file.name}: ${message}`, "pdf-render");
  } finally {
    await loadingTask?.destroy();
  }
}

interface PdfDocumentProxy {
  numPages: number;
  getPage(pageNumber: number): Promise<{
    getViewport(options: { scale: number }): { width: number; height: number };
    render(options: { canvasContext: CanvasContext; viewport: unknown }): { promise: Promise<void> };
    cleanup(): void;
  }>;
}

interface PdfLoadingTask {
  promise: Promise<PdfDocumentProxy>;
  destroy(): Promise<void>;
}

interface PdfJsModule {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument(options: { data: Uint8Array }): PdfLoadingTask;
}

async function loadPdfJs(): Promise<PdfJsModule> {
  try {
    // Dynamic import protects SSR and keeps the large renderer out of the
    // initial bundle. PDF.js v6 requires an explicit worker URL even when it
    // falls back to a same-origin worker, otherwise PDF uploads fail at render.
    const pdfjs = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfJsModule;
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.mjs", import.meta.url).toString();
    return pdfjs;
  } catch {
    throw new DocumentPreparationError("PDF support could not be loaded.", "browser-api");
  }
}

function createCanvas(width: number, height: number): CanvasLike {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function getCanvasContext(canvas: CanvasLike): CanvasContext {
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new DocumentPreparationError("Canvas rendering is unavailable.", "browser-api");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  return context;
}

function dimensionsForLongEdge(width: number, height: number, targetLongEdge: number): { width: number; height: number } {
  const scale = Math.min(1, targetLongEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function drawOrientedImage(
  context: CanvasContext,
  image: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  outputWidth: number,
  outputHeight: number,
  orientation: number,
): void {
  context.save();
  switch (orientation) {
    case 2:
      context.translate(outputWidth, 0);
      context.scale(-1, 1);
      break;
    case 3:
      context.translate(outputWidth, outputHeight);
      context.rotate(Math.PI);
      break;
    case 4:
      context.translate(0, outputHeight);
      context.scale(1, -1);
      break;
    case 5:
      context.rotate(Math.PI / 2);
      context.scale(1, -1);
      break;
    case 6:
      context.translate(outputWidth, 0);
      context.rotate(Math.PI / 2);
      break;
    case 7:
      context.translate(outputWidth, outputHeight);
      context.rotate(Math.PI / 2);
      context.scale(-1, 1);
      break;
    case 8:
      context.translate(0, outputHeight);
      context.rotate(-Math.PI / 2);
      break;
    default:
      break;
  }
  const swapped = orientation >= 5 && orientation <= 8;
  context.drawImage(image, 0, 0, sourceWidth, sourceHeight, 0, 0, swapped ? outputHeight : outputWidth, swapped ? outputWidth : outputHeight);
  context.restore();
}

async function pendingPageFromCanvas(
  canvas: CanvasLike,
  sourceFileName: string,
  sourceKind: DocumentInputKind,
  config: Required<DocumentPreparationOptions>,
): Promise<PendingPreparedPage> {
  const encoded = await canvasToCompressedJpeg(canvas, config.maxPreparedPageBytes);
  const blob = encoded.blob;
  const file = new File([blob], pageFileName(sourceFileName), { type: "image/jpeg" });
  const hash = await sha256(file);
  return {
    sourceFileName,
    sourceKind,
    file,
    blob: file,
    mimeType: "image/jpeg",
    width: encoded.width,
    height: encoded.height,
    sha256: hash,
    previewUrl: URL.createObjectURL(file),
  };
}

async function canvasToCompressedJpeg(canvas: CanvasLike, maxBytes: number): Promise<{ blob: Blob; width: number; height: number }> {
  let scale = 1;
  for (let resizeAttempt = 0; resizeAttempt < 4; resizeAttempt += 1) {
    const workingCanvas = scale === 1 ? canvas : resizeCanvas(canvas, scale);
    for (const quality of [0.9, 0.8, 0.7, 0.6, 0.5]) {
      const blob = await canvasToBlob(workingCanvas, "image/jpeg", quality);
      if (blob.size <= maxBytes) return { blob, width: workingCanvas.width, height: workingCanvas.height };
    }
    scale *= 0.8;
  }
  throw new DocumentPreparationError(
    `The page could not be compressed below ${formatBytes(maxBytes)}. Try a clearer or smaller scan.`,
    "image-compress",
  );
}

function resizeCanvas(canvas: CanvasLike, scale: number): CanvasLike {
  const output = createCanvas(Math.max(1, Math.round(canvas.width * scale)), Math.max(1, Math.round(canvas.height * scale)));
  const context = getCanvasContext(output);
  context.drawImage(canvas as CanvasImageSource, 0, 0, output.width, output.height);
  return output;
}

async function canvasToBlob(canvas: CanvasLike, type: string, quality: number): Promise<Blob> {
  if ("convertToBlob" in canvas) return canvas.convertToBlob({ type, quality });
  return new Promise<Blob>((resolve, reject) => {
    (canvas as HTMLCanvasElement).toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new DocumentPreparationError("The browser could not encode the image.", "image-compress"));
    }, type, quality);
  });
}

function pageFileName(sourceFileName: string): string {
  const base = sourceFileName.replace(/\.[^.]+$/, "") || "page";
  return `${base}.jpg`;
}

function formatBytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024) * 10) / 10} MB`;
}

/** Minimal EXIF parser for the JPEG orientation tag (0x0112). */
export async function readJpegExifOrientation(file: Blob): Promise<number> {
  const bytes = new DataView(await file.slice(0, 128 * 1024).arrayBuffer());
  if (bytes.byteLength < 4 || bytes.getUint16(0) !== 0xffd8) return 1;
  let offset = 2;
  while (offset + 4 <= bytes.byteLength) {
    if (bytes.getUint8(offset) !== 0xff) break;
    const marker = bytes.getUint8(offset + 1);
    const length = bytes.getUint16(offset + 2);
    if (marker === 0xe1 && offset + 10 <= bytes.byteLength && bytes.getUint32(offset + 4) === 0x45786966) {
      const tiff = offset + 10;
      const littleEndian = bytes.getUint16(tiff) === 0x4949;
      if (bytes.getUint16(tiff + 2, littleEndian) !== 0x002a) return 1;
      const ifd = tiff + bytes.getUint32(tiff + 4, littleEndian);
      if (ifd + 2 > bytes.byteLength) return 1;
      const entries = bytes.getUint16(ifd, littleEndian);
      for (let index = 0; index < entries; index += 1) {
        const entry = ifd + 2 + index * 12;
        if (entry + 12 > bytes.byteLength) return 1;
        if (bytes.getUint16(entry, littleEndian) === 0x0112) {
          const orientation = bytes.getUint16(entry + 8, littleEndian);
          return orientation >= 1 && orientation <= 8 ? orientation : 1;
        }
      }
      return 1;
    }
    if (length < 2) return 1;
    offset += 2 + length;
  }
  return 1;
}
