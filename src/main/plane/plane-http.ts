const DEFAULT_TIMEOUT_MS = 30_000
const MAX_RATE_LIMIT_RETRIES = 3
const BASE_RETRY_DELAY_MS = 1_000
const MAX_RETRY_DELAY_MS = 15_000
const MAX_PAGINATION_PAGES = 100

export class PlaneApiError extends Error {
  readonly status: number
  readonly retryAfterMs?: number

  constructor(message: string, status: number, retryAfterMs?: number) {
    super(message)
    this.name = 'PlaneApiError'
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

export type PlaneRequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  body?: unknown
  query?: Record<string, string | number | undefined>
  signal?: AbortSignal
  timeoutMs?: number
}

let customFetch: typeof fetch | null = null
let customSleep: ((ms: number, signal?: AbortSignal) => Promise<void>) | null = null

export function setPlaneHttpTestHooks(hooks: {
  fetch?: typeof fetch | null
  sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | null
}): void {
  customFetch = hooks.fetch ?? null
  customSleep = hooks.sleep ?? null
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) {
    return undefined
  }
  const seconds = Number(header.trim())
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.ceil(seconds * 1000), MAX_RETRY_DELAY_MS)
  }
  const dateMs = Date.parse(header)
  if (Number.isFinite(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), MAX_RETRY_DELAY_MS)
  }
  return undefined
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (customSleep) {
    return customSleep(ms, signal)
  }
  if (ms <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Plane request aborted.'))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('Plane request aborted.'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function buildUrl(
  baseUrl: string,
  path: string,
  query?: Record<string, string | number | undefined>
): string {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`)
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') {
        url.searchParams.set(key, String(value))
      }
    }
  }
  return url.toString()
}

export function isPlaneRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function sanitizeErrorBody(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    return ''
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (isPlaneRecord(parsed)) {
      for (const key of ['detail', 'error', 'message']) {
        const entry = parsed[key]
        if (typeof entry === 'string' && entry.trim()) {
          return entry.trim().slice(0, 200)
        }
      }
    }
  } catch {
    // Plain text fallback below.
  }
  return trimmed.replace(/\s+/g, ' ').slice(0, 200)
}

export async function planeFetchJson<T = unknown>(
  baseUrl: string,
  apiKey: string,
  path: string,
  options: PlaneRequestOptions = {}
): Promise<T> {
  const method = options.method ?? 'GET'
  const url = buildUrl(baseUrl, path, options.query)
  const fetchImpl = customFetch ?? globalThis.fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt += 1) {
    const controller = new AbortController()
    const onExternalAbort = () => controller.abort(options.signal?.reason)
    if (options.signal?.aborted) {
      throw options.signal.reason ?? new Error('Plane request aborted.')
    }
    options.signal?.addEventListener('abort', onExternalAbort, { once: true })
    const timer = setTimeout(
      () => controller.abort(new Error('Plane request timed out.')),
      timeoutMs
    )
    timer.unref?.()

    let response: Response
    try {
      response = await fetchImpl(url, {
        method,
        headers: {
          'X-API-Key': apiKey,
          Accept: 'application/json',
          ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal
      })
    } catch (error) {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onExternalAbort)
      if (options.signal?.aborted) {
        throw error
      }
      const detail = error instanceof Error ? error.message : 'Network error'
      throw new PlaneApiError(`Plane request failed (${method} ${path}): ${detail}`, 0)
    } finally {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onExternalAbort)
    }

    if (response.status === 429) {
      const retryAfterMs =
        parseRetryAfterMs(response.headers.get('retry-after')) ??
        Math.min(BASE_RETRY_DELAY_MS * 2 ** attempt, MAX_RETRY_DELAY_MS)
      if (attempt < MAX_RATE_LIMIT_RETRIES) {
        await sleep(retryAfterMs, options.signal)
        continue
      }
      throw new PlaneApiError(
        `Plane API rate limit reached (HTTP 429) on ${method} ${path}.`,
        429,
        retryAfterMs
      )
    }

    if (!response.ok) {
      const bodyText = await response.text().catch(() => '')
      const detail = sanitizeErrorBody(bodyText)
      const suffix = detail ? `: ${detail}` : ''
      throw new PlaneApiError(
        `Plane API returned HTTP ${response.status} on ${method} ${path}${suffix}`,
        response.status
      )
    }

    if (response.status === 204) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: 204 responses carry no body; callers expect T | undefined.
      return undefined as T
    }
    const text = await response.text()
    if (!text.trim()) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: empty responses carry no body; callers expect T | undefined.
      return undefined as T
    }
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: generic JSON response boundary validated by callers.
      return JSON.parse(text) as T
    } catch {
      throw new PlaneApiError(
        `Plane API returned invalid JSON on ${method} ${path}.`,
        response.status
      )
    }
  }

  throw new PlaneApiError(`Plane API request exhausted retries on ${method} ${path}.`, 429)
}

export async function planeFetchPaginated(
  baseUrl: string,
  apiKey: string,
  path: string,
  options: Omit<PlaneRequestOptions, 'method' | 'body'> & { maxItems?: number } = {}
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = []
  const seenIds = new Set<string>()
  const seenCursors = new Set<string>()
  const maxItems = options.maxItems ?? 500
  let cursor: string | undefined

  for (let pageIndex = 0; pageIndex < MAX_PAGINATION_PAGES; pageIndex += 1) {
    const page = await planeFetchJson<unknown>(baseUrl, apiKey, path, {
      ...options,
      method: 'GET',
      query: {
        per_page: Math.min(100, Math.max(1, maxItems)),
        ...options.query,
        ...(cursor ? { cursor } : {})
      }
    })

    let pageRows: unknown[]
    let hasMore = false
    let nextCursor: string | undefined

    if (Array.isArray(page)) {
      pageRows = page
    } else if (isPlaneRecord(page) && Array.isArray(page.results)) {
      pageRows = page.results
      hasMore = page.next_page_results === true
      nextCursor =
        typeof page.next_cursor === 'string' && page.next_cursor ? page.next_cursor : undefined
    } else {
      throw new PlaneApiError(`Unexpected Plane list response on GET ${path}.`, 502)
    }

    for (const row of pageRows) {
      if (!isPlaneRecord(row)) {
        continue
      }
      const id = typeof row.id === 'string' ? row.id : undefined
      if (id) {
        if (seenIds.has(id)) {
          continue
        }
        seenIds.add(id)
      }
      rows.push(row)
      if (rows.length >= maxItems) {
        return rows
      }
    }

    if (!hasMore || !nextCursor || seenCursors.has(nextCursor)) {
      return rows
    }
    seenCursors.add(nextCursor)
    cursor = nextCursor
  }

  return rows
}
