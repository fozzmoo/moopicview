import { describe, it, expect, vi } from 'vitest'
import {
  scaledSize,
  buildClipboardBlob,
  CLIPBOARD_EDGE_STEPS,
  MAX_CLIPBOARD_BLOB_BYTES,
} from './clipboard'

describe('scaledSize', () => {
  it('scales a landscape photo so the longest edge equals the cap', () => {
    expect(scaledSize(6000, 4000, 2048)).toEqual({ width: 2048, height: 1365 })
  })

  it('scales a portrait photo so the longest edge equals the cap', () => {
    expect(scaledSize(4000, 6000, 2048)).toEqual({ width: 1365, height: 2048 })
  })

  it('never upscales a smaller image', () => {
    expect(scaledSize(800, 600, 2048)).toEqual({ width: 800, height: 600 })
    expect(scaledSize(2048, 1024, 2048)).toEqual({ width: 2048, height: 1024 })
  })

  it('keeps at least 1px on extreme aspect ratios', () => {
    const size = scaledSize(100000, 10, 2048)
    expect(size.width).toBe(2048)
    expect(size.height).toBeGreaterThanOrEqual(1)
  })
})

describe('buildClipboardBlob', () => {
  const fakeBlobOfSize = (bytes: number) => new Blob([new Uint8Array(bytes)])

  it('steps down until the blob fits the byte budget', async () => {
    const sizes: Record<number, number> = {
      2048: MAX_CLIPBOARD_BLOB_BYTES + 1024 * 1024,
      1600: MAX_CLIPBOARD_BLOB_BYTES + 512 * 1024,
      1280: 2 * 1024 * 1024,
      1024: 1024 * 1024,
    }
    const encode = vi.fn(async (maxEdge: number) => fakeBlobOfSize(sizes[maxEdge]))

    const blob = await buildClipboardBlob(encode)

    expect(blob.size).toBe(2 * 1024 * 1024)
    expect(encode.mock.calls.map(([edge]) => edge)).toEqual([2048, 1600, 1280])
  })

  it('uses the largest size when it already fits', async () => {
    const encode = vi.fn(async () => fakeBlobOfSize(1024 * 1024))

    const blob = await buildClipboardBlob(encode)

    expect(blob.size).toBe(1024 * 1024)
    expect(encode).toHaveBeenCalledTimes(1)
    expect(encode).toHaveBeenCalledWith(CLIPBOARD_EDGE_STEPS[0])
  })

  it('falls back to the smallest step even if it is still over budget', async () => {
    const encode = vi.fn(async (maxEdge: number) => fakeBlobOfSize(MAX_CLIPBOARD_BLOB_BYTES + maxEdge))

    const blob = await buildClipboardBlob(encode)

    expect(encode).toHaveBeenCalledTimes(CLIPBOARD_EDGE_STEPS.length)
    expect(blob.size).toBe(
      MAX_CLIPBOARD_BLOB_BYTES + CLIPBOARD_EDGE_STEPS[CLIPBOARD_EDGE_STEPS.length - 1],
    )
  })
})
