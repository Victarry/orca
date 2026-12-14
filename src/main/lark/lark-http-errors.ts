// Shared error types, classifiers, and JSON narrowers for Feishu/Lark HTTP transport.
export type LarkRawRecord = Record<string, unknown>
export type LarkApiErrorRecord = {
  at: number
  path: string
  httpStatus: number
  code: number | null
}

const TOKEN_EXPIRED_CODES = new Set([99991661, 99991663, 99991664])
const AUTH_ERROR_CODES = new Set([10003, 10014, 20001, 99991660, 99991665])
const PERMISSION_PENDING_CODES = new Set([99991672, 99991679, 99991668, 230027, 10012])

export class LarkApiError extends Error {
  readonly httpStatus: number
  readonly code: number | null
  readonly apiMessage: string
  readonly path: string
  readonly retryAfterSec: number | null

  constructor(options: {
    httpStatus: number
    code: number | null
    apiMessage: string
    path: string
    retryAfterSec?: number | null
  }) {
    super(
      `Lark API error on ${options.path} (HTTP ${options.httpStatus}, code ${options.code ?? 'none'}): ${options.apiMessage}`
    )
    this.name = 'LarkApiError'
    this.httpStatus = options.httpStatus
    this.code = options.code
    this.apiMessage = options.apiMessage
    this.path = options.path
    this.retryAfterSec = options.retryAfterSec ?? null
  }
}

export const isLarkTokenExpiredError = (error: unknown): boolean =>
  error instanceof LarkApiError && error.code !== null && TOKEN_EXPIRED_CODES.has(error.code)

export const isLarkAuthError = (error: unknown): boolean =>
  error instanceof LarkApiError &&
  (error.httpStatus === 401 || (error.code !== null && AUTH_ERROR_CODES.has(error.code)))

export function isLarkPermissionPendingError(error: unknown): boolean {
  if (!(error instanceof LarkApiError)) {
    return false
  }
  if (error.code !== null && PERMISSION_PENDING_CODES.has(error.code)) {
    return true
  }
  const msg = error.apiMessage.toLowerCase()
  return msg.includes('im:message.group_msg') || msg.includes('approval') || msg.includes('scope')
}

export function asLarkRecord(value: unknown): LarkRawRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowed to non-null plain object above.
      (value as LarkRawRecord)
    : null
}

export const asLarkString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

export const asLarkNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

export function parseResetSeconds(headers: Headers): number | null {
  const raw = headers.get('x-ogw-ratelimit-reset') ?? headers.get('retry-after')
  const parsed = raw ? Number(raw) : Number.NaN
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

export function tryParseRecord(text: string): LarkRawRecord | null {
  try {
    return asLarkRecord(JSON.parse(text))
  } catch {
    return null
  }
}

export function abortError(): Error {
  const err = new Error('The operation was aborted.')
  err.name = 'AbortError'
  return err
}

export function raceWithSignal<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return work
  }
  if (signal.aborted) {
    return Promise.reject(abortError())
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(abortError())
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(abortError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
