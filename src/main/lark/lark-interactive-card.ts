// Readable text extractor for Feishu/Lark interactive cards (flattened event shape + Card JSON 1.0/2.0).
import { asLarkRecord, asLarkString, type LarkRawRecord } from './lark-http-transport'

export const MAX_LARK_INTERACTIVE_CARD_CHARS = 24 * 1024
const MAX_CARD_DEPTH = 20
const TRUNCATED_SUFFIX = '\n... [truncated]'
const LOCALE_ORDER = ['zh_cn', 'en_us', 'ja_jp'] as const

export function truncateLarkText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text
  }
  const budget = Math.max(0, maxChars - TRUNCATED_SUFFIX.length)
  return `${text.slice(0, budget).trimEnd()}${TRUNCATED_SUFFIX}`
}

function formatLink(label: string | undefined, href: string | undefined): string {
  const cleanLabel = label?.trim()
  const cleanHref = href?.trim()
  if (!cleanHref) {
    return cleanLabel ?? ''
  }
  return !cleanLabel || cleanLabel === cleanHref ? cleanHref : `[${cleanLabel}](${cleanHref})`
}

function pickLocalized<T>(map: LarkRawRecord | null, pick: (v: unknown) => T | null): T | null {
  if (!map) {
    return null
  }
  const ordered = [...LOCALE_ORDER.map((k) => map[k]), ...Object.values(map)]
  for (const candidate of ordered) {
    const found = pick(candidate)
    if (found !== null) {
      return found
    }
  }
  return null
}

function readTextObject(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  const rec = asLarkRecord(value)
  if (!rec) {
    return ''
  }
  const direct = asLarkString(rec.content) ?? asLarkString(rec.text)
  if (direct !== undefined) {
    return direct
  }
  const i18n = asLarkRecord(rec.i18n) ?? asLarkRecord(rec.i18n_content)
  return pickLocalized(i18n, (v) => (typeof v === 'string' && v.trim() ? v : null)) ?? ''
}

function readButtonUrl(rec: LarkRawRecord): string | undefined {
  const multi = asLarkRecord(rec.multi_url)
  const direct =
    asLarkString(rec.url) ??
    asLarkString(rec.href) ??
    asLarkString(multi?.url) ??
    asLarkString(multi?.pc_url) ??
    asLarkString(multi?.android_url)
  if (direct) {
    return direct
  }
  if (Array.isArray(rec.behaviors)) {
    for (const entry of rec.behaviors) {
      const b = asLarkRecord(entry)
      if (b?.type === 'open_url') {
        const url =
          asLarkString(b.default_url) ?? asLarkString(b.pc_url) ?? asLarkString(b.android_url)
        if (url) {
          return url
        }
      }
    }
  }
  return undefined
}

function extractInlineNode(node: unknown): string {
  if (typeof node === 'string') {
    return node
  }
  const rec = asLarkRecord(node)
  if (!rec) {
    return ''
  }
  const tag = asLarkString(rec.tag)
  if (tag === 'hr' || tag === 'emotion' || tag === 'emoji') {
    return ''
  }
  if (tag === 'a') {
    return formatLink(asLarkString(rec.text) ?? readTextObject(rec), asLarkString(rec.href))
  }
  if (tag === 'at') {
    const who =
      asLarkString(rec.user_name) ??
      asLarkString(rec.name) ??
      asLarkString(rec.text) ??
      asLarkString(rec.user_id)
    return who ? (who.startsWith('@') ? who : `@${who}`) : ''
  }
  if (tag === 'img') {
    const alt = readTextObject(rec.alt).trim()
    return alt ? `[image: ${alt}]` : '[image]'
  }
  if (tag === 'button') {
    const label = readTextObject(rec.text) || asLarkString(rec.content) || ''
    const url = readButtonUrl(rec)
    return url ? formatLink(label, url) : label.trim() ? `[${label.trim()}]` : ''
  }
  return asLarkString(rec.text) ?? asLarkString(rec.content) ?? readTextObject(rec)
}

function extractTableLines(rec: LarkRawRecord): string[] {
  const rows = Array.isArray(rec.rows) ? rec.rows : []
  const cols = (Array.isArray(rec.columns) ? rec.columns : [])
    .map(asLarkRecord)
    .filter((c): c is LarkRawRecord => c !== null)
    .map((c) => ({
      name: asLarkString(c.name) ?? '',
      label: asLarkString(c.display_name) ?? asLarkString(c.name) ?? ''
    }))
    .filter((c) => c.name.length > 0)
  const cellText = (v: unknown) =>
    (typeof v === 'string' || typeof v === 'number' ? String(v) : readTextObject(v)).trim()
  const lines: string[] = []
  for (const rawRow of rows) {
    const row = asLarkRecord(rawRow)
    if (!row) {
      continue
    }
    const pairs = (cols.length > 0 ? cols : Object.keys(row).map((name) => ({ name, label: name })))
      .map((col) => {
        const val = cellText(row[col.name])
        return val ? `${col.label}: ${val}` : ''
      })
      .filter(Boolean)
    if (pairs.length > 0) {
      lines.push(pairs.join(' | '))
    }
  }
  return lines
}

function extractChildren(items: unknown, depth: number, out: string[]): void {
  if (!Array.isArray(items)) {
    return
  }
  for (const item of items) {
    extractCardElement(item, depth, out)
  }
}

function extractCardElement(element: unknown, depth: number, out: string[]): void {
  if (depth > MAX_CARD_DEPTH) {
    return
  }
  if (Array.isArray(element)) {
    const rowText = element.map(extractInlineNode).join('').trim()
    if (rowText) {
      out.push(rowText)
    }
    return
  }
  const rec = asLarkRecord(element)
  if (!rec) {
    return
  }
  const tag = asLarkString(rec.tag)
  if (tag === 'hr') {
    return
  }
  if (tag === 'markdown' || tag === 'plain_text' || tag === 'lark_md' || tag === 'button') {
    const text = (tag === 'button' ? extractInlineNode(rec) : readTextObject(rec)).trim()
    if (text) {
      out.push(text)
    }
    return
  }
  if (tag === 'div') {
    const mainText = readTextObject(rec.text).trim()
    if (mainText) {
      out.push(mainText)
    }
    if (Array.isArray(rec.fields)) {
      const fields = rec.fields
        .map((entry) => readTextObject(asLarkRecord(entry)?.text).trim())
        .filter(Boolean)
      if (fields.length > 0) {
        out.push(fields.join('\n'))
      }
    }
    if (rec.extra) {
      extractCardElement(rec.extra, depth + 1, out)
    }
    return
  }
  if (tag === 'column_set') {
    extractChildren(rec.columns, depth + 1, out)
    return
  }
  if (tag === 'column' || tag === 'form' || tag === 'interactive_container') {
    extractChildren(rec.elements, depth + 1, out)
    return
  }
  if (tag === 'collapsible_panel') {
    const panelTitle = readTextObject(asLarkRecord(rec.header)?.title).trim()
    if (panelTitle) {
      out.push(panelTitle)
    }
    extractChildren(rec.elements, depth + 1, out)
    return
  }
  if (tag === 'note' || tag === 'action') {
    const rawList = tag === 'note' ? rec.elements : rec.actions
    const parts = (Array.isArray(rawList) ? rawList : [])
      .map((item) => extractInlineNode(item).trim())
      .filter(Boolean)
    if (parts.length > 0) {
      out.push(parts.join(tag === 'note' ? ' ' : ' · '))
    }
    return
  }
  if (tag === 'img') {
    const alt = readTextObject(rec.alt).trim()
    if (alt) {
      out.push(`[image: ${alt}]`)
    }
    return
  }
  if (tag === 'table') {
    const lines = extractTableLines(rec)
    if (lines.length > 0) {
      out.push(lines.join('\n'))
    }
    return
  }
  const fallback = (readTextObject(rec.text) || readTextObject(rec)).trim()
  if (fallback) {
    out.push(fallback)
  }
  extractChildren(rec.elements, depth + 1, out)
}

/** Extracts readable text from a Feishu/Lark `interactive` card payload, falling back to raw text. */
export function extractLarkInteractiveCardText(
  content: string,
  maxChars: number = MAX_LARK_INTERACTIVE_CARD_CHARS
): string {
  const trimmedRaw = content.trim()
  if (!trimmedRaw) {
    return ''
  }
  let card: LarkRawRecord | null = null
  try {
    card = asLarkRecord(JSON.parse(trimmedRaw))
  } catch {
    return truncateLarkText(trimmedRaw, maxChars)
  }
  if (!card) {
    return truncateLarkText(trimmedRaw, maxChars)
  }
  const blocks: string[] = []
  const flatTitle = asLarkString(card.title)?.trim()
  if (flatTitle) {
    blocks.push(flatTitle)
  }
  const header =
    asLarkRecord(card.header) ?? pickLocalized(asLarkRecord(card.i18n_header), asLarkRecord)
  if (header) {
    const title = readTextObject(header.title).trim()
    if (title && title !== flatTitle) {
      blocks.push(title)
    }
    const subtitle = readTextObject(header.subtitle).trim()
    if (subtitle) {
      blocks.push(subtitle)
    }
  }
  const body = asLarkRecord(card.body)
  const elements = Array.isArray(body?.elements)
    ? body.elements
    : Array.isArray(card.elements)
      ? card.elements
      : (pickLocalized(asLarkRecord(card.i18n_elements), (v) => (Array.isArray(v) ? v : null)) ??
        [])
  extractChildren(elements, 0, blocks)
  const normalized = blocks
    .map((b) =>
      b
        .split('\n')
        .map((line) => line.trimEnd())
        .join('\n')
        .trim()
    )
    .filter(Boolean)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return normalized
    ? truncateLarkText(normalized, maxChars)
    : truncateLarkText(trimmedRaw, maxChars)
}
