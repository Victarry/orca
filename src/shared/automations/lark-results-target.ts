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
