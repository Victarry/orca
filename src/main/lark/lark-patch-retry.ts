// Bounded short-backoff retry helper for non-drainer terminal Lark PATCH operations.
import { isPermanentLarkClientError, LarkLifecycleAbortedError } from './lark-bridge-delivery'

export const DEFAULT_PATCH_RETRY_BASE_MS = 250
export const DEFAULT_PATCH_MAX_ATTEMPTS = 4

export type LarkPatchRetryOptions = {
  maxAttempts?: number
  retryBaseMs?: number
  isStillActive?: () => boolean
}

function waitDelay(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/**
 * Retries a terminal Lark PATCH/delivery operation on transient/uncertain errors up to
 * `maxAttempts` (default 1 initial + 3 retries with short exponential backoff), stopping
 * immediately on permanent 4xx errors or when `isStillActive()` becomes false.
 */
export async function retryTransientLarkPatch<T>(
  op: () => Promise<T>,
  options: LarkPatchRetryOptions = {}
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_PATCH_MAX_ATTEMPTS)
  const retryBaseMs = options.retryBaseMs ?? DEFAULT_PATCH_RETRY_BASE_MS
  const stillActive = () => !options.isStillActive || options.isStillActive()
  let lastError: unknown
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (!stillActive()) {
      throw new LarkLifecycleAbortedError()
    }
    try {
      return await op()
    } catch (error) {
      lastError = error
      if (
        error instanceof LarkLifecycleAbortedError ||
        !stillActive() ||
        isPermanentLarkClientError(error) ||
        attempt + 1 >= maxAttempts
      ) {
        throw error
      }
      await waitDelay(retryBaseMs * 2 ** attempt)
    }
  }
  throw lastError
}
