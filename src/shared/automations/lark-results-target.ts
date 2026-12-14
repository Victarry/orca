// Target syntax parsing for Feishu/Lark automation results: owner, oc_..., <appId>:owner, <appId>:oc_...

const LARK_APP_ID_PATTERN = /^cli_[A-Za-z0-9_-]+$/
const LARK_CHAT_ID_PATTERN = /^oc_[A-Za-z0-9_-]+$/

export type ParsedLarkAutomationTarget = {
  appId?: string
  target: string
  normalized: string
}

export function parseLarkAutomationTarget(raw: string): ParsedLarkAutomationTarget | null {
  const trimmed = raw.trim()
  const body = trimmed.startsWith('lark:') ? trimmed.slice('lark:'.length).trim() : trimmed
  if (!body) {
    return null
  }
  if (body === 'owner' || LARK_CHAT_ID_PATTERN.test(body)) {
    return { target: body, normalized: body }
  }
  const idx = body.indexOf(':')
  if (idx <= 0 || idx === body.length - 1) {
    return null
  }
  const appId = body.slice(0, idx).trim()
  const target = body.slice(idx + 1).trim()
  if (!LARK_APP_ID_PATTERN.test(appId)) {
    return null
  }
  if (target !== 'owner' && !LARK_CHAT_ID_PATTERN.test(target)) {
    return null
  }
  return { appId, target, normalized: `${appId}:${target}` }
}

export function isValidLarkAutomationTarget(raw: string): boolean {
  return parseLarkAutomationTarget(raw) !== null
}

/**
 * Resolves and freezes a Feishu/Lark automation target to an explicit `<appId>:<target>` at save time.
 * Under a single bound App A, bare `owner` / `oc_...` is persisted as `cli_A:owner` / `cli_A:oc_...`
 * so later unbinding App A and binding App B never silently reroutes scheduled deliveries.
 */
export function qualifyLarkAutomationTarget(
  raw: string,
  boundAppIds: readonly string[]
): ParsedLarkAutomationTarget {
  const parsed = parseLarkAutomationTarget(raw)
  if (!parsed) {
    throw new Error(
      'Results go to Feishu / Lark by owner, oc_<chatId>, <appId>:owner, or <appId>:oc_<chatId>.'
    )
  }
  if (parsed.appId) {
    if (boundAppIds.length > 0 && !boundAppIds.includes(parsed.appId)) {
      throw new Error(`Feishu / Lark app "${parsed.appId}" is not bound to this bot.`)
    }
    return parsed
  }
  if (boundAppIds.length === 1) {
    const appId = boundAppIds[0]!
    return { appId, target: parsed.target, normalized: `${appId}:${parsed.target}` }
  }
  if (boundAppIds.length === 0) {
    throw new Error(
      'This bot has no connected Feishu / Lark app; connect an app before saving a Feishu / Lark automation target.'
    )
  }
  throw new Error(
    `Bot has multiple Feishu / Lark apps (${boundAppIds.join(', ')}). Specify <appId>:${parsed.target}.`
  )
}

/** Normalizes and freezes a `resultsTo.lark` value during automation create/update persistence. */
export function resolveSavedLarkAutomationTarget(
  nextRaw: string,
  savedLarkRaw: string | undefined,
  boundAppIds: readonly string[] | undefined
): string {
  const parsed = parseLarkAutomationTarget(nextRaw)
  if (!parsed) {
    throw new Error(
      'Results go to Feishu / Lark by owner, oc_<chatId>, <appId>:owner, or <appId>:oc_<chatId>.'
    )
  }
  if (boundAppIds === undefined) {
    return parsed.normalized
  }
  const unchangedSaved =
    savedLarkRaw !== undefined &&
    parseLarkAutomationTarget(savedLarkRaw)?.normalized === parsed.normalized
  if (unchangedSaved && parsed.appId) {
    return parsed.normalized
  }
  return qualifyLarkAutomationTarget(nextRaw, boundAppIds).normalized
}
