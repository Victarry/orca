// Bounded async semaphore with AbortSignal support for host-wide Lark attachment downloads.
export const LARK_HOST_MAX_CONCURRENT_DOWNLOADS = 6

function createAbortError(): Error {
  const err = new Error('The operation was aborted.')
  err.name = 'AbortError'
  return err
}

export class LarkDownloadLimiter {
  private active = 0
  private readonly waiters: (() => void)[] = []

  constructor(private readonly maxConcurrent: number = LARK_HOST_MAX_CONCURRENT_DOWNLOADS) {}

  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(createAbortError())
    }
    const release = (): void => {
      this.active = Math.max(0, this.active - 1)
      const next = this.waiters.shift()
      if (next) {
        next()
      }
    }
    if (this.active < this.maxConcurrent) {
      this.active += 1
      return Promise.resolve(release)
    }
    return new Promise<() => void>((resolve, reject) => {
      let settled = false
      const grant = (): void => {
        if (settled) {
          return
        }
        settled = true
        signal?.removeEventListener('abort', onAbort)
        this.active += 1
        resolve(release)
      }
      const onAbort = (): void => {
        if (settled) {
          return
        }
        settled = true
        const idx = this.waiters.indexOf(grant)
        if (idx !== -1) {
          this.waiters.splice(idx, 1)
        }
        reject(createAbortError())
      }
      this.waiters.push(grant)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }
}
