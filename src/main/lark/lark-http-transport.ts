// Authenticated fetch transport for Feishu/Lark Open APIs: token cache, 429 backoff, and error ring.
import { larkEndpoints, type LarkRegion } from '../../shared/connector-bot-lark-contract'
import {
  LARK_MAX_ERROR_BODY_BYTES,
  LarkAttachmentTooLargeError,
  readBoundedTextResponse,
  readLarkBinaryResponse,
  type LarkBinaryRequestOptions
} from './lark-binary-stream'
import {
  abortError,
  asLarkNumber,
  asLarkRecord,
  asLarkString,
  defaultSleep,
  isLarkAuthError,
  isLarkPermissionPendingError,
  isLarkTokenExpiredError,
  LarkApiError,
  parseResetSeconds,
  raceWithSignal,
  tryParseRecord,
  type LarkApiErrorRecord,
  type LarkRawRecord
} from './lark-http-errors'

export {
  asLarkNumber,
  asLarkRecord,
  asLarkString,
  isLarkAuthError,
  isLarkPermissionPendingError,
  isLarkTokenExpiredError,
  LarkApiError,
  LarkAttachmentTooLargeError,
  type LarkApiErrorRecord,
  type LarkBinaryRequestOptions,
  type LarkRawRecord
}

const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_RATE_LIMIT_RETRIES = 3
const MAX_RECORDED_ERRORS = 20
const TOKEN_REFRESH_LEAD_MS = 300_000
const RATE_LIMIT_CODE = 99991400
const MAX_RATE_LIMIT_WAIT_SEC = 30

export type LarkRestClientOptions = {
  appId: string
  appSecret: string
  region: LarkRegion
  baseUrl?: string
  fetchImpl?: typeof fetch
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  maxRateLimitRetries?: number
  timeoutMs?: number
}

export class LarkHttpTransport {
  readonly appId: string
  readonly region: LarkRegion
  readonly baseUrl: string
  private readonly appSecret: string
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  private readonly maxRateLimitRetries: number
  private readonly timeoutMs: number
  private tokenCache: { token: string; refreshAt: number } | null = null
  private inflightToken: Promise<string> | null = null
  private readonly errorRing: LarkApiErrorRecord[] = []

  constructor(options: LarkRestClientOptions) {
    this.appId = options.appId
    this.appSecret = options.appSecret
    this.region = options.region
    this.baseUrl = (options.baseUrl ?? larkEndpoints(options.region).openApiBaseUrl).replace(
      /\/+$/,
      ''
    )
    this.fetchImpl = options.fetchImpl ?? fetch
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? defaultSleep
    this.maxRateLimitRetries = options.maxRateLimitRetries ?? DEFAULT_MAX_RATE_LIMIT_RETRIES
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  lastErrors(): LarkApiErrorRecord[] {
    return [...this.errorRing]
  }

  async getTenantAccessToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.tokenCache && this.now() < this.tokenCache.refreshAt) {
      return this.tokenCache.token
    }
    if (this.inflightToken) {
      return this.inflightToken
    }
    const pending = this.fetchTenantAccessToken()
    this.inflightToken = pending
    try {
      return await pending
    } finally {
      if (this.inflightToken === pending) {
        this.inflightToken = null
      }
    }
  }

  authedJson(method: string, path: string, body?: unknown): Promise<LarkRawRecord> {
    return this.executeWithAuthRetry(async (token) => {
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json; charset=utf-8'
      }
      const init = {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      }
      return this.request(path, init, (response) => this.readJsonResponse(path, response))
    })
  }

  authedMultipart(path: string, form: FormData): Promise<LarkRawRecord> {
    return this.executeWithAuthRetry(async (token) => {
      const init = { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form }
      return this.request(path, init, (response) => this.readJsonResponse(path, response))
    })
  }

  authedBinary(
    path: string,
    options?: LarkBinaryRequestOptions
  ): Promise<{ bytes: Buffer; contentType?: string }> {
    return this.executeWithAuthRetry(
      async (token, remainingMs) => {
        const init = { method: 'GET', headers: { Authorization: `Bearer ${token}` } }
        return this.request(
          path,
          init,
          async (response) => {
            if (!response.ok) {
              const parsed = tryParseRecord(
                await readBoundedTextResponse(response, LARK_MAX_ERROR_BODY_BYTES)
              )
              throw this.recordError(
                path,
                response.status,
                parsed,
                parseResetSeconds(response.headers)
              )
            }
            return {
              bytes: await readLarkBinaryResponse(response, options?.maxBytes),
              contentType: response.headers.get('content-type') ?? undefined
            }
          },
          { signal: options?.signal, timeoutMs: remainingMs ?? options?.timeoutMs }
        )
      },
      { signal: options?.signal, timeoutMs: options?.timeoutMs }
    )
  }

  private async fetchTenantAccessToken(): Promise<string> {
    const path = '/open-apis/auth/v3/tenant_access_token/internal'
    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: this.appId, app_secret: this.appSecret })
    }
    const body = await this.request(path, init, (response) => this.readJsonResponse(path, response))
    const token = asLarkString(body.tenant_access_token)
    if (!token) {
      throw this.recordError(path, 200, body)
    }
    const ttlMs = Math.max(1_000, (asLarkNumber(body.expire) ?? 7200) * 1_000)
    const leadMs = Math.min(TOKEN_REFRESH_LEAD_MS, Math.floor(ttlMs * 0.2))
    this.tokenCache = { token, refreshAt: this.now() + ttlMs - leadMs }
    return token
  }

  private async executeWithAuthRetry<T>(
    work: (token: string, remainingMs?: number) => Promise<T>,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<T> {
    const deadline = options?.timeoutMs !== undefined ? this.now() + options.timeoutMs : undefined
    let tokenRefreshed = false
    for (let rateAttempt = 0; ; rateAttempt += 1) {
      if (options?.signal?.aborted) {
        throw abortError()
      }
      const remainingMs = deadline !== undefined ? deadline - this.now() : undefined
      if (remainingMs !== undefined && remainingMs <= 0) {
        throw abortError()
      }
      try {
        const token = await raceWithSignal(this.getTenantAccessToken(), options?.signal)
        return await work(
          token,
          deadline !== undefined ? Math.max(1, deadline - this.now()) : undefined
        )
      } catch (error) {
        if (options?.signal?.aborted) {
          throw abortError()
        }
        if (!tokenRefreshed && isLarkTokenExpiredError(error)) {
          this.tokenCache = null
          tokenRefreshed = true
          rateAttempt -= 1
          continue
        }
        if (
          error instanceof LarkApiError &&
          (error.httpStatus === 429 || error.code === RATE_LIMIT_CODE) &&
          rateAttempt < this.maxRateLimitRetries
        ) {
          const waitSec = Math.min(MAX_RATE_LIMIT_WAIT_SEC, error.retryAfterSec ?? 2 ** rateAttempt)
          const waitMs = Math.max(10, waitSec * 1_000)
          if (deadline !== undefined && this.now() + waitMs > deadline) {
            throw abortError()
          }
          await raceWithSignal(this.sleep(waitMs, options?.signal), options?.signal)
          continue
        }
        throw error
      }
    }
  }

  private async readJsonResponse(path: string, response: Response): Promise<LarkRawRecord> {
    const text = response.ok
      ? await response.text()
      : await readBoundedTextResponse(response, LARK_MAX_ERROR_BODY_BYTES)
    const parsed = tryParseRecord(text)
    const code = asLarkNumber(parsed?.code) ?? null
    if (!response.ok || (code !== null && code !== 0)) {
      throw this.recordError(path, response.status, parsed, parseResetSeconds(response.headers))
    }
    return parsed ?? {}
  }

  private recordError(
    path: string,
    httpStatus: number,
    parsed: LarkRawRecord | null,
    retryAfterSec: number | null = null
  ): LarkApiError {
    const code = asLarkNumber(parsed?.code) ?? null
    const cleanPath = path.split('?')[0] ?? path
    this.errorRing.push({ at: this.now(), path: cleanPath, httpStatus, code })
    if (this.errorRing.length > MAX_RECORDED_ERRORS) {
      this.errorRing.shift()
    }
    return new LarkApiError({
      httpStatus,
      code,
      apiMessage: asLarkString(parsed?.msg) ?? `HTTP ${httpStatus}`,
      path: cleanPath,
      retryAfterSec
    })
  }

  private async request<T>(
    path: string,
    init: RequestInit,
    read: (response: Response) => Promise<T>,
    options?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? this.timeoutMs)
    timer.unref?.()
    const signal = options?.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal
    try {
      const url = `${this.baseUrl}${path}`
      return await read(await this.fetchImpl(url, { ...init, signal }))
    } finally {
      clearTimeout(timer)
    }
  }
}
