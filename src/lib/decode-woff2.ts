const WOFF2_MAGIC = 0x774f4632; // "wOF2"

/** Returns `true` if the buffer starts with the WOFF2 magic bytes. */
export function isWoff2(data: ArrayBuffer): boolean {
  if (data.byteLength < 4) return false;
  return new DataView(data).getUint32(0) === WOFF2_MAGIC;
}

/**
 * If the buffer is a WOFF2 font, decompress it to raw TTF/OTF.
 * Otherwise return the buffer unchanged.
 *
 * Load the decoder only when the input is compressed.
 */
export async function ensureRawFont(
  data: ArrayBuffer,
): Promise<ArrayBuffer> {
  if (!isWoff2(data)) return data;
  const { default: decompress } = await import("woff2-encoder/decompress");
  const result = await decompress(new Uint8Array(data));
  // A decoder can return a view into a larger buffer. Only expose font bytes.
  if (result.buffer instanceof ArrayBuffer && result.byteLength === result.buffer.byteLength) {
    return result.buffer;
  }
  return Uint8Array.from(result).buffer;
}
