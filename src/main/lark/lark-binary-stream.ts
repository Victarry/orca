// Bounded streaming binary and error-text readers for Feishu/Lark HTTP responses.
export const LARK_MAX_ERROR_BODY_BYTES = 64 * 1024

export class LarkAttachmentTooLargeError extends Error {
  readonly maxBytes: number
  readonly actualBytes?: number

  constructor(maxBytes: number, actualBytes?: number) {
    super(
      actualBytes !== undefined
        ? `Lark attachment exceeds ${maxBytes} byte limit (${actualBytes} bytes)`
        : `Lark attachment exceeds ${maxBytes} byte limit`
    )
    this.name = 'LarkAttachmentTooLargeError'
    this.maxBytes = maxBytes
    this.actualBytes = actualBytes
  }
}

export type LarkBinaryRequestOptions = {
  maxBytes?: number
  timeoutMs?: number
  signal?: AbortSignal
}

export async function readLarkBinaryResponse(
  response: Response,
  maxBytes?: number
): Promise<Buffer> {
  if (maxBytes === undefined) {
    return Buffer.from(await response.arrayBuffer())
  }
  const declared = Number.parseInt(response.headers.get('content-length') ?? '', 10)
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new LarkAttachmentTooLargeError(maxBytes, declared)
  }
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer())
    if (buf.byteLength > maxBytes) {
      throw new LarkAttachmentTooLargeError(maxBytes, buf.byteLength)
    }
    return buf
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (value) {
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new LarkAttachmentTooLargeError(maxBytes, total)
        }
        chunks.push(value)
      }
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

/** Reads at most `maxBytes` of UTF-8 response text and cancels any remainder to prevent OOM on error bodies. */
export async function readBoundedTextResponse(
  response: Response,
  maxBytes: number = LARK_MAX_ERROR_BODY_BYTES
): Promise<string> {
  if (!response.body) {
    const text = await response.text()
    return Buffer.byteLength(text, 'utf8') > maxBytes
      ? Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8')
      : text
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (!value) {
        continue
      }
      const remaining = maxBytes - total
      if (value.byteLength >= remaining) {
        chunks.push(value.subarray(0, remaining))
        total += remaining
        await reader.cancel().catch(() => {})
        break
      }
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total).toString('utf8')
}
