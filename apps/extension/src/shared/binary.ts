/**
 * Chunk-safe binary <-> base64 helpers for relaying cover images and small videos
 * between MV3 Background Service Worker and Content Scripts without stack overflow.
 */

const CHUNK_SIZE = 0x4000; // 16 KiB per chunk (fast & stack-safe for 100MB+ videos)

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, i + CHUNK_SIZE);
    chunks.push(String.fromCharCode.apply(null, slice as unknown as number[]));
  }
  return btoa(chunks.join(""));
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.includes(",") ? base64.slice(base64.indexOf(",") + 1) : base64;
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
