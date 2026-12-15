// Conversation ID helpers and structured message text/attachment extraction for Feishu/Lark events.
import { asLarkNumber, asLarkRecord, asLarkString, type LarkRawRecord } from './lark-http-transport'
import { extractLarkInteractiveCardText } from './lark-interactive-card'
import type { LarkMessageMention } from './lark-ws-events'

export type LarkInboundAttachmentSpec = {
  kind: 'image' | 'file' | 'audio' | 'media'
  fileKey: string
  resourceType: 'image' | 'file'
  fileName?: string
  durationMs?: number
  coverImageKey?: string
}

export type LarkParsedInboundMessage = {
  text: string
  attachments: LarkInboundAttachmentSpec[]
  unsupportedOnly: boolean
}

/** A post node's text; an anchor keeps its destination beside a different label (`label (href)`)
 *  so the agent receives the address the label hides, without duplicating an already-visible URL. */
function postNodeText(node: unknown): string {
  const record = asLarkRecord(node)
  const text = asLarkString(record?.text) ?? ''
  const href = record?.tag === 'a' ? asLarkString(record.href) : undefined
  const label = text.trimEnd()
  if (!href || label === href) {
    return text
  }
  return label ? `${label} (${href})${text.slice(label.length)}` : href
}

function postNodeAttachment(node: unknown): LarkInboundAttachmentSpec | null {
  const record = asLarkRecord(node)
  if (!record) {
    return null
  }
  if (record.tag === 'img') {
    const fileKey = asLarkString(record.image_key)
    return fileKey ? { kind: 'image', fileKey, resourceType: 'image' } : null
  }
  if (record.tag === 'media') {
    const fileKey = asLarkString(record.file_key)
    const coverImageKey = asLarkString(record.image_key)
    const fileName = asLarkString(record.file_name)
    if (fileKey) {
      return {
        kind: 'media',
        fileKey,
        resourceType: 'file',
        ...(fileName ? { fileName } : {}),
        ...(coverImageKey ? { coverImageKey } : {})
      }
    }
    return coverImageKey ? { kind: 'image', fileKey: coverImageKey, resourceType: 'image' } : null
  }
  return null
}

function unwrapPostPayload(parsed: LarkRawRecord): LarkRawRecord {
  if (Array.isArray(parsed.content) || typeof parsed.title === 'string') {
    return parsed
  }
  for (const locale of ['zh_cn', 'en_us', 'ja_jp']) {
    const candidate = asLarkRecord(parsed[locale])
    if (candidate && (Array.isArray(candidate.content) || typeof candidate.title === 'string')) {
      return candidate
    }
  }
  for (const value of Object.values(parsed)) {
    const candidate = asLarkRecord(value)
    if (candidate && (Array.isArray(candidate.content) || typeof candidate.title === 'string')) {
      return candidate
    }
  }
  return parsed
}

function stripBotMentions(
  rawText: string,
  mentions: readonly LarkMessageMention[],
  botOpenId?: string
): string {
  let cleaned = rawText
  for (const mention of mentions) {
    if (botOpenId && mention.openId === botOpenId) {
      const escaped = mention.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      cleaned = cleaned.replace(new RegExp(`${escaped}(?![A-Za-z0-9_])`, 'g'), '')
    }
  }
  return cleaned.trim()
}

function tryParseJsonRecord(content: string): LarkRawRecord | null {
  try {
    return asLarkRecord(JSON.parse(content))
  } catch {
    return null
  }
}

export function larkConversationExternalId(appId: string, containerId: string): string {
  return `${appId}:${containerId}`
}

export function larkMessageRef(appId: string, chatId: string, messageId: string): string {
  return `lark:${appId}:${chatId}:${messageId}`
}

export function parseLarkConversationExternalId(
  externalId: string
): { appId: string; containerId: string } | null {
  const idx = externalId.indexOf(':')
  if (idx <= 0 || idx === externalId.length - 1) {
    return null
  }
  return { appId: externalId.slice(0, idx), containerId: externalId.slice(idx + 1) }
}

export function parseLarkInboundMessage(
  msgType: string,
  content: string,
  mentions: readonly LarkMessageMention[],
  botOpenId?: string
): LarkParsedInboundMessage {
  if (msgType === 'sticker') {
    return { text: '', attachments: [], unsupportedOnly: true }
  }
  const parsed = tryParseJsonRecord(content)
  if (msgType === 'image') {
    const fileKey = asLarkString(parsed?.image_key)
    return fileKey
      ? {
          text: '',
          attachments: [{ kind: 'image', fileKey, resourceType: 'image' }],
          unsupportedOnly: false
        }
      : { text: '', attachments: [], unsupportedOnly: true }
  }
  if (msgType === 'file') {
    const fileKey = asLarkString(parsed?.file_key)
    const fileName = asLarkString(parsed?.file_name)
    return fileKey
      ? {
          text: '',
          attachments: [
            { kind: 'file', fileKey, resourceType: 'file', ...(fileName ? { fileName } : {}) }
          ],
          unsupportedOnly: false
        }
      : { text: '', attachments: [], unsupportedOnly: true }
  }
  if (msgType === 'audio') {
    const fileKey = asLarkString(parsed?.file_key)
    const durationMs = asLarkNumber(parsed?.duration)
    return fileKey
      ? {
          text: '',
          attachments: [
            {
              kind: 'audio',
              fileKey,
              resourceType: 'file',
              ...(durationMs !== undefined ? { durationMs } : {})
            }
          ],
          unsupportedOnly: false
        }
      : { text: '', attachments: [], unsupportedOnly: true }
  }
  if (msgType === 'media') {
    const fileKey = asLarkString(parsed?.file_key)
    const coverImageKey = asLarkString(parsed?.image_key)
    const fileName = asLarkString(parsed?.file_name)
    const durationMs = asLarkNumber(parsed?.duration)
    if (fileKey) {
      return {
        text: '',
        attachments: [
          {
            kind: 'media',
            fileKey,
            resourceType: 'file',
            ...(fileName ? { fileName } : {}),
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(coverImageKey ? { coverImageKey } : {})
          }
        ],
        unsupportedOnly: false
      }
    }
    return coverImageKey
      ? {
          text: '',
          attachments: [{ kind: 'image', fileKey: coverImageKey, resourceType: 'image' }],
          unsupportedOnly: false
        }
      : { text: '', attachments: [], unsupportedOnly: true }
  }
  if (msgType === 'post' && parsed) {
    const post = unwrapPostPayload(parsed)
    const title = asLarkString(post.title)
    const attachments: LarkInboundAttachmentSpec[] = []
    const rows = (Array.isArray(post.content) ? post.content : []).flatMap((row) => {
      if (!Array.isArray(row)) {
        return []
      }
      for (const node of row) {
        const attachment = postNodeAttachment(node)
        if (attachment) {
          attachments.push(attachment)
        }
      }
      return [row.map(postNodeText).join('')]
    })
    const rawText = [title, ...rows].filter(Boolean).join('\n')
    return {
      text: stripBotMentions(rawText, mentions, botOpenId),
      attachments,
      unsupportedOnly: false
    }
  }
  if (msgType === 'interactive') {
    const cardText = extractLarkInteractiveCardText(content)
    return {
      text: stripBotMentions(cardText, mentions, botOpenId) || '[interactive]',
      attachments: [],
      unsupportedOnly: false
    }
  }
  if (msgType === 'merge_forward') {
    return {
      text: '[Merged and forwarded messages]',
      attachments: [],
      unsupportedOnly: false
    }
  }
  const rawText = msgType === 'text' && parsed ? (asLarkString(parsed.text) ?? '') : content
  return {
    text: stripBotMentions(rawText, mentions, botOpenId),
    attachments: [],
    unsupportedOnly: false
  }
}

// Preserved for legacy callers/tests: these types carry only resource keys, never direct text.
const ATTACHMENT_ONLY_MSG_TYPES: ReadonlySet<string> = new Set([
  'image',
  'file',
  'audio',
  'media',
  'sticker'
])

export function extractLarkMessageText(
  msgType: string,
  content: string,
  mentions: readonly LarkMessageMention[],
  botOpenId?: string
): string | null {
  if (ATTACHMENT_ONLY_MSG_TYPES.has(msgType)) {
    return null
  }
  return parseLarkInboundMessage(msgType, content, mentions, botOpenId).text
}
