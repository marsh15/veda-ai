/**
 * Reads raster dimensions from image headers without decoding pixels. Keeping
 * this small parser at the request boundary lets us reject decompression bombs
 * before an external OCR or vision service is asked to decode them.
 */
export interface ImageDimensions {
  width: number;
  height: number;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const JPEG_SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return bytes.length >= prefix.length && prefix.every((byte, index) => bytes[index] === byte);
}

function asDimensions(width: number, height: number): ImageDimensions | null {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 ? { width, height } : null;
}

function readPngDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 24 || !startsWith(bytes, PNG_SIGNATURE)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return asDimensions(view.getUint32(16), view.getUint32(20));
}

function readJpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset++];
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) return null;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) return null;
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (length < 8) return null;
      return asDimensions((bytes[offset + 5] << 8) | bytes[offset + 6], (bytes[offset + 3] << 8) | bytes[offset + 4]);
    }
    offset += length;
  }
  return null;
}

function readLittleEndian24(bytes: Uint8Array, offset: number): number | null {
  if (offset + 3 > bytes.length) return null;
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function readWebpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 12 || new TextDecoder().decode(bytes.slice(0, 4)) !== "RIFF" || new TextDecoder().decode(bytes.slice(8, 12)) !== "WEBP") return null;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const chunk = new TextDecoder().decode(bytes.slice(offset, offset + 4));
    const size = new DataView(bytes.buffer, bytes.byteOffset + offset + 4, 4).getUint32(0, true);
    const data = offset + 8;
    if (data + size > bytes.length) return null;
    if (chunk === "VP8X" && size >= 10) {
      const width = readLittleEndian24(bytes, data + 4);
      const height = readLittleEndian24(bytes, data + 7);
      return width === null || height === null ? null : asDimensions(width + 1, height + 1);
    }
    if (chunk === "VP8 " && size >= 10 && bytes[data + 3] === 0x9d && bytes[data + 4] === 0x01 && bytes[data + 5] === 0x2a) {
      const width = (bytes[data + 6] | (bytes[data + 7] << 8)) & 0x3fff;
      const height = (bytes[data + 8] | (bytes[data + 9] << 8)) & 0x3fff;
      return asDimensions(width, height);
    }
    if (chunk === "VP8L" && size >= 5 && bytes[data] === 0x2f) {
      const width = 1 + ((bytes[data + 1] | (bytes[data + 2] << 8)) & 0x3fff);
      const height = 1 + (((bytes[data + 2] >> 6) | (bytes[data + 3] << 2) | (bytes[data + 4] << 10)) & 0x3fff);
      return asDimensions(width, height);
    }
    offset = data + size + (size % 2);
  }
  return null;
}

export function readImageDimensions(bytes: Uint8Array, mimeType: "image/jpeg" | "image/png" | "image/webp"): ImageDimensions | null {
  if (mimeType === "image/jpeg") return readJpegDimensions(bytes);
  if (mimeType === "image/png") return readPngDimensions(bytes);
  return readWebpDimensions(bytes);
}

export function hasSafePixelCount(dimensions: ImageDimensions, maxPixels: number): boolean {
  return Number.isSafeInteger(maxPixels) && maxPixels > 0 && dimensions.width <= Math.floor(maxPixels / dimensions.height);
}
