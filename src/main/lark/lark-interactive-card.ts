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
  const openUrl = (Array.isArray(rec.behaviors) ? rec.behaviors : [])
    .map(asLarkRecord)
    .find((b) => b?.type === 'open_url')
  return (
    asLarkString(openUrl?.default_url) ??
    asLarkString(openUrl?.pc_url) ??
    asLarkString(openUrl?.android_url)
  )
}

function joinInlineFragments(fragments: readonly string[]): string {
  let out = ''
  for (const part of fragments) {
    if (!part) {
      continue
    }
    out += out && !/\s$/.test(out) && !/^\s/.test(part) ? ` ${part}` : part
  }
  return out
}

function extractInlineNode(node: unknown, depth: number): string {
  if (depth > MAX_CARD_DEPTH) {
    return ''
  }
  if (typeof node === 'string') {
    return node
  }
  if (Array.isArray(node)) {
    return node.map((child) => extractInlineNode(child, depth + 1)).join('')
  }
  const rec = asLarkRecord(node)
  if (!rec) {
    return ''
  }
  const tag = asLarkString(rec.tag)
  if (tag === 'hr' || tag === 'emotion' || tag === 'emoji') {
    return ''
  }
  if (tag === 'note' && Array.isArray(rec.elements)) {
    return joinInlineFragments(rec.elements.map((child) => extractInlineNode(child, depth + 1)))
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
  const rows = (Array.isArray(rec.rows) ? rec.rows : [])
    .map(asLarkRecord)
    .filter((r): r is LarkRawRecord => r !== null)
  const cols = (Array.isArray(rec.columns) ? rec.columns : [])
    .map(asLarkRecord)
    .filter((c): c is LarkRawRecord => Boolean(c && asLarkString(c.name)))
    .map((c) => ({
      name: asLarkString(c.name)!,
      label: asLarkString(c.display_name) ?? asLarkString(c.name)!
    }))
  const cell = (v: unknown) =>
    (typeof v === 'string' || typeof v === 'number' ? String(v) : readTextObject(v)).trim()
  return rows
    .map((row) =>
      (cols.length > 0 ? cols : Object.keys(row).map((name) => ({ name, label: name })))
        .map((c) => {
          const val = cell(row[c.name])
          return val ? `${c.label}: ${val}` : ''
        })
        .filter(Boolean)
        .join(' | ')
    )
    .filter(Boolean)
}

function extractChildren(items: unknown, depth: number, out: string[]): void {
  if (!Array.isArray(items)) {
    return
  }
  for (const item of items) {
    extractCardElement(item, depth, out)
  }
}

function pushTrimmed(out: string[], value: string | undefined): void {
  const clean = value?.trim()
  if (clean) {
    out.push(clean)
  }
}

function extractCardElement(element: unknown, depth: number, out: string[]): void {
  if (depth > MAX_CARD_DEPTH) {
    return
  }
  if (Array.isArray(element)) {
    pushTrimmed(out, element.map((item) => extractInlineNode(item, depth + 1)).join(''))
    return
  }
  const rec = asLarkRecord(element)
  const tag = asLarkString(rec?.tag)
  if (!rec || tag === 'hr') {
    return
  }
  if (tag === 'markdown' || tag === 'plain_text' || tag === 'lark_md' || tag === 'button') {
    pushTrimmed(out, tag === 'button' ? extractInlineNode(rec, depth + 1) : readTextObject(rec))
    return
  }
  if (tag === 'div') {
    pushTrimmed(out, readTextObject(rec.text))
    if (Array.isArray(rec.fields)) {
      pushTrimmed(
        out,
        rec.fields
          .map((entry) => readTextObject(asLarkRecord(entry)?.text).trim())
          .filter(Boolean)
          .join('\n')
      )
    }
    if (rec.extra) {
      extractCardElement(rec.extra, depth + 1, out)
    }
    return
  }
  if (
    tag === 'column_set' ||
    tag === 'column' ||
    tag === 'form' ||
    tag === 'interactive_container'
  ) {
    extractChildren(tag === 'column_set' ? rec.columns : rec.elements, depth + 1, out)
    return
  }
  if (tag === 'collapsible_panel') {
    pushTrimmed(out, readTextObject(asLarkRecord(rec.header)?.title))
    extractChildren(rec.elements, depth + 1, out)
    return
  }
  if (tag === 'note' || tag === 'action') {
    const rawList = tag === 'note' ? rec.elements : rec.actions
    const parts = (Array.isArray(rawList) ? rawList : [])
      .map((item) => extractInlineNode(item, depth + 1))
      .filter((s) => s.trim().length > 0)
    pushTrimmed(
      out,
      tag === 'note' ? joinInlineFragments(parts) : parts.map((s) => s.trim()).join(' · ')
    )
    return
  }
  if (tag === 'img') {
    const alt = readTextObject(rec.alt).trim()
    pushTrimmed(out, alt ? `[image: ${alt}]` : undefined)
    return
  }
  if (tag === 'table') {
    pushTrimmed(out, extractTableLines(rec).join('\n'))
    return
  }
  pushTrimmed(out, readTextObject(rec.text) || readTextObject(rec))
  extractChildren(rec.elements, depth + 1, out)
}

/** Extracts visible text from a Feishu/Lark `interactive` card payload; never dumps structured JSON metadata. */
export function extractLarkInteractiveCardText(
  content: string,
  maxChars: number = MAX_LARK_INTERACTIVE_CARD_CHARS,
  options: { fallbackToRaw?: boolean } = {}
): string {
  const fallbackToRaw = options.fallbackToRaw ?? true
  const trimmedRaw = content.trim()
  if (!trimmedRaw) {
    return ''
  }
  let card: LarkRawRecord | null = null
  try {
    card = asLarkRecord(JSON.parse(trimmedRaw))
  } catch {
    return fallbackToRaw ? truncateLarkText(trimmedRaw, maxChars) : ''
  }
  if (!card) {
    return fallbackToRaw ? truncateLarkText(trimmedRaw, maxChars) : ''
  }
  const blocks: string[] = []
  const flatTitle = asLarkString(card.title)?.trim()
  if (flatTitle) {
    blocks.push(flatTitle)
  }
  const header =
    asLarkRecord(card.header) ?? pickLocalized(asLarkRecord(card.i18n_header), asLarkRecord)
  const title = readTextObject(header?.title).trim()
  const subtitle = readTextObject(header?.subtitle).trim()
  if (title && title !== flatTitle) {
    blocks.push(title)
  }
  if (subtitle) {
    blocks.push(subtitle)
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
        .map((l) => l.trimEnd())
        .join('\n')
        .trim()
    )
    .filter(Boolean)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return normalized ? truncateLarkText(normalized, maxChars) : ''
}
