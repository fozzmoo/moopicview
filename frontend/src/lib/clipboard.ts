// Helpers for the "Copy" action in the photo viewer.
//
// Copying means pasting into chat/email/docs, not archival transfer, so
// the clipboard gets a scaled-down PNG (longest edge <= 2048px, stepped
// down until the blob is reasonably small). The blob exists only in
// browser memory for the duration of the clipboard write — nothing
// clipboard-sized is generated or retained by the server.

export const CLIPBOARD_EDGE_STEPS = [2048, 1600, 1280, 1024] as const;
export const MAX_CLIPBOARD_BLOB_BYTES = 4 * 1024 * 1024;

export interface ScaledSize {
  width: number;
  height: number;
}

/** Dimensions fitting width×height within maxEdge on the longest side. Never upscales. */
export function scaledSize(width: number, height: number, maxEdge: number): ScaledSize {
  const longest = Math.max(width, height);
  if (!Number.isFinite(longest) || longest <= 0 || longest <= maxEdge) {
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Encode at each edge step (largest first) until the blob fits the byte
 * budget. Returns the smallest step's blob even if still over budget —
 * a slightly large paste beats no paste. `encode` is injected so this
 * logic is testable without a real canvas.
 */
export async function buildClipboardBlob(
  encode: (maxEdge: number) => Promise<Blob>,
): Promise<Blob> {
  let blob: Blob | undefined;
  for (const maxEdge of CLIPBOARD_EDGE_STEPS) {
    blob = await encode(maxEdge);
    if (blob.size <= MAX_CLIPBOARD_BLOB_BYTES) {
      return blob;
    }
  }
  if (!blob) {
    throw new Error('Failed to encode clipboard image');
  }
  return blob;
}
