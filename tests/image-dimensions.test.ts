import { describe, expect, it } from "vitest";

import { hasSafePixelCount, readImageDimensions } from "@/lib/image-dimensions";

describe("image header dimensions", () => {
  it("reads PNG dimensions without decoding image pixels", () => {
    const png = new Uint8Array([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
      0, 0, 0x07, 0xd0, 0, 0, 0x0b, 0xb8,
    ]);
    const dimensions = readImageDimensions(png, "image/png");
    expect(dimensions).toEqual({ width: 2000, height: 3000 });
    expect(hasSafePixelCount(dimensions!, 6_000_000)).toBe(true);
    expect(hasSafePixelCount(dimensions!, 5_999_999)).toBe(false);
  });

  it("returns null for malformed image headers", () => {
    expect(readImageDimensions(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), "image/jpeg")).toBeNull();
    expect(readImageDimensions(new Uint8Array([137, 80, 78, 71]), "image/png")).toBeNull();
  });
});
