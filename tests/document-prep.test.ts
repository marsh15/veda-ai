import { describe, expect, it } from "vitest";

import {
  mapWithConcurrency,
  assertRasterDimensions,
  readJpegExifOrientation,
  sha256,
  sniffDocumentMimeType,
  validateDocumentFiles,
} from "@/lib/document-prep";

function file(bytes: number[], name: string, type = ""): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

describe("document preparation validation", () => {
  it("recognizes allowed types exclusively by their file signatures", () => {
    expect(sniffDocumentMimeType(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe("application/pdf");
    expect(sniffDocumentMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffDocumentMimeType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(sniffDocumentMimeType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe("image/webp");
    expect(sniffDocumentMimeType(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBeNull();
  });

  it("accepts an unlabelled valid file but rejects a MIME type spoof", async () => {
    const jpeg = file([0xff, 0xd8, 0xff, 0xe0], "scan.jpg");
    const unlabelled = await validateDocumentFiles([jpeg]);
    expect(unlabelled).toMatchObject({ valid: true, files: [{ mimeType: "image/jpeg", kind: "image" }] });

    const spoofed = file([0xff, 0xd8, 0xff, 0xe0], "scan.pdf", "application/pdf");
    const result = await validateDocumentFiles([spoofed]);
    expect(result.valid).toBe(false);
    expect(result.issues[0]).toMatchObject({ code: "mime-mismatch" });
  });

  it("reports empty, unsupported, and over-limit selections", async () => {
    const empty = file([], "empty.png", "image/png");
    const unknown = file([1, 2, 3], "virus.exe", "application/octet-stream");
    const first = await validateDocumentFiles([empty, unknown]);
    expect(first.issues.map((issue) => issue.code)).toEqual(["empty-file", "unsupported-file"]);

    const tooMany = await validateDocumentFiles(
      [file([0xff, 0xd8, 0xff], "a.jpg"), file([0xff, 0xd8, 0xff], "b.jpg")],
      { maxFiles: 1 },
    );
    expect(tooMany.issues).toContainEqual(expect.objectContaining({ code: "too-many-files" }));
  });

  it("accepts either one PDF or an ordered image group, never a mix", async () => {
    const pdf = file([0x25, 0x50, 0x44, 0x46, 0x2d], "paper.pdf", "application/pdf");
    const image = file([0xff, 0xd8, 0xff], "page.jpg", "image/jpeg");

    await expect(validateDocumentFiles([pdf])).resolves.toMatchObject({ valid: true });
    await expect(validateDocumentFiles([image, file([0xff, 0xd8, 0xff], "page-2.jpg", "image/jpeg")])).resolves.toMatchObject({ valid: true });
    await expect(validateDocumentFiles([pdf, image])).resolves.toMatchObject({ valid: false, issues: [expect.objectContaining({ code: "mixed-document-kinds" })] });
    await expect(validateDocumentFiles([pdf, file([0x25, 0x50, 0x44, 0x46, 0x2d], "paper-2.pdf", "application/pdf")])).resolves.toMatchObject({ valid: false, issues: [expect.objectContaining({ code: "mixed-document-kinds" })] });
  });

  it("caps total source bytes independently of individual file limits", async () => {
    const first = file([0xff, 0xd8, 0xff, 0, 0], "first.jpg", "image/jpeg");
    const second = file([0xff, 0xd8, 0xff, 0, 0], "second.jpg", "image/jpeg");
    const result = await validateDocumentFiles([first, second], { maxTotalSourceBytes: 8 });
    expect(result).toMatchObject({ valid: false, issues: [expect.objectContaining({ code: "selection-too-large" })] });
  });
});

describe("document preparation helpers", () => {
  it("hashes data with SHA-256", async () => {
    expect(await sha256(new Blob(["abc"]))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("limits async processing to two concurrent items while retaining result order", async () => {
    let active = 0;
    let peak = 0;
    const result = await mapWithConcurrency([1, 2, 3, 4, 5], async (value) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return value * 2;
    });
    expect(result).toEqual([2, 4, 6, 8, 10]);
    expect(peak).toBe(2);
  });

  it("defaults safely when a JPEG does not include an EXIF orientation", async () => {
    expect(await readJpegExifOrientation(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])]))).toBe(1);
  });

  it("rejects invalid and oversized decoded rasters before canvas allocation", () => {
    expect(() => assertRasterDimensions(2_000, 2_000, 4_000_000, "image")).not.toThrow();
    expect(() => assertRasterDimensions(2_001, 2_000, 4_000_000, "image")).toThrow("pixel limit");
    expect(() => assertRasterDimensions(0, 2_000, 4_000_000, "image")).toThrow("pixel limit");
  });
});
