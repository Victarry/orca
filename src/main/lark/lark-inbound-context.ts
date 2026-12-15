// Expands merge_forward bundles and fetches topic root message context via Lark REST API.
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { asLarkRecord, asLarkString } from './lark-http-transport'
import { extractLarkInteractiveCardText, truncateLarkText } from './lark-interactive-card'
import { parseLarkInboundMessage, type LarkInboundAttachmentSpec } from './lark-message-text'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'

export const MAX_LARK_MERGE_FORWARD_ITEMS = 50
export const MAX_LARK_MERGE_FORWARD_DEPTH = 2
export const MAX_LARK_MERGE_FORWARD_CHARS = 24 * 1024
export const MAX_LARK_ROOT_CONTEXT_CHARS = 16 * 1024

export type LarkTopicRootContext = {
  text: string
  senderId?: string
  senderType?: string
}

const VISIBLE_MEDIA_TYPES = new Set(['image', 'file', 'audio', 'media'])

function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    return asLarkRecord(JSON.parse(raw))
  } catch {
    return null
  }
}

function describeAttachmentSpec(spec: LarkInboundAttachmentSpec): string {
  if (spec.kind === 'image') {
    return '[image]'
  }
  if (spec.kind === 'audio') {
    const sec =
      spec.durationMs && spec.durationMs > 0
        ? ` (${Math.max(1, Math.round(spec.durationMs / 1000))}s)`
        : ''
    return `[audio${sec}]`
  }
  if (spec.kind === 'media') {
    return spec.fileName ? `[media: ${spec.fileName}]` : '[media]'
  }
  return spec.fileName ? `[file: ${spec.fileName}]` : '[file]'
}

/** Strict visible-only formatter for REST-fetched messages (topic roots and merge_forward items). */
export function formatLarkListedMessageBody(item: LarkListedMessage, botOpenId?: string): string {
  const placeholder = `[${item.msgType || 'message'}]`
  const raw = item.bodyContent ?? ''
  if (!raw.trim()) {
    return placeholder
  }
  if (item.msgType === 'text') {
    const parsedJson = parseJsonObject(raw)
    if (!parsedJson || asLarkString(parsedJson.text) === undefined) {
      return placeholder
    }
    const text = parseLarkInboundMessage('text', raw, item.mentions ?? [], botOpenId).text.trim()
    return text || placeholder
  }
  if (item.msgType === 'interactive') {
    const visible = extractLarkInteractiveCardText(raw, MAX_LARK_MERGE_FORWARD_CHARS, {
      fallbackToRaw: false
    })
    if (!visible) {
      return placeholder
    }
    const stripped = parseLarkInboundMessage(
      'text',
      JSON.stringify({ text: visible }),
      item.mentions ?? [],
      botOpenId
    ).text.trim()
    return stripped || placeholder
  }
  if (item.msgType === 'post') {
    if (!parseJsonObject(raw)) {
      return placeholder
    }
    const parsed = parseLarkInboundMessage('post', raw, item.mentions ?? [], botOpenId)
    const parts = [
      parsed.text.trim(),
      parsed.attachments.length > 0 ? parsed.attachments.map(describeAttachmentSpec).join(' ') : ''
    ].filter(Boolean)
    return parts.join('\n') || placeholder
  }
  if (VISIBLE_MEDIA_TYPES.has(item.msgType)) {
    const parsed = parseLarkInboundMessage(item.msgType, raw, item.mentions ?? [], botOpenId)
    return parsed.attachments.length > 0
      ? parsed.attachments.map(describeAttachmentSpec).join(' ')
      : placeholder
  }
  return placeholder
}

export function toLarkRootContextItem(
  root: LarkTopicRootContext,
  options: {
    isSenderAuthorized: (openId: string) => boolean
    resolveSenderName?: (openId: string) => string | undefined
  }
): ConnectorContextItem {
  if ((root.senderType && root.senderType !== 'user') || !root.senderId) {
    return {
      kind: 'bot',
      ...(root.senderId ? { name: root.senderId } : {}),
      text: root.text
    }
  }
  const name = options.resolveSenderName?.(root.senderId)
  return {
    kind: options.isSenderAuthorized(root.senderId) ? 'earlier' : 'no_access',
    userId: root.senderId,
    ...(name ? { name } : {}),
    text: root.text
  }
}

function compareByCreateTime(
  a: LarkListedMessage,
  b: LarkListedMessage,
  indexMap: Map<string, number>
): number {
  const ta = a.createTime ? Number(a.createTime) : Number.NaN
  const tb = b.createTime ? Number(b.createTime) : Number.NaN
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    return ta - tb
  }
  return (indexMap.get(a.messageId) ?? 0) - (indexMap.get(b.messageId) ?? 0)
}

function senderLabel(item: LarkListedMessage): string {
  if (item.senderId) {
    return item.senderType && item.senderType !== 'user'
      ? `${item.senderId} (${item.senderType})`
      : item.senderId
  }
  return item.senderType || 'unknown'
}

function formatIndentedEntry(who: string, body: string, indent: string): string {
  const lines = body.split('\n')
  if (lines.length <= 1) {
    return `${indent}- ${who}: ${body}`
  }
  return `${indent}- ${who}:\n${lines.map((line) => `${indent}  ${line}`).join('\n')}`
}

type MergeForwardState = {
  count: number
  omitted: number
  visited: Set<string>
  maxItems: number
  maxDepth: number
  botOpenId?: string
}

async function expandMergeForwardChildren(
  client: Pick<LarkRestClient, 'getMessageItems'>,
  containerId: string,
  allItems: readonly LarkListedMessage[],
  depth: number,
  state: MergeForwardState
): Promise<string[]> {
  const indexMap = new Map<string, number>()
  allItems.forEach((item, idx) => indexMap.set(item.messageId, idx))

  const byUpper = allItems.filter(
    (item) =>
      item.upperMessageId === containerId &&
      !(item.messageId === containerId && item.msgType === 'merge_forward')
  )
  const directChildren =
    byUpper.length > 0
      ? byUpper
      : depth === 0
        ? allItems.filter(
            (item) =>
              !item.upperMessageId &&
              !(item.messageId === containerId && item.msgType === 'merge_forward')
          )
        : []

  const sorted = [...directChildren].sort((a, b) => compareByCreateTime(a, b, indexMap))
  const lines: string[] = []
  const indent = '  '.repeat(depth)

  for (const child of sorted) {
    if (state.count >= state.maxItems) {
      state.omitted += 1
      continue
    }
    state.count += 1
    const who = senderLabel(child)
    if (child.msgType === 'merge_forward') {
      if (depth + 1 >= state.maxDepth || state.visited.has(child.messageId)) {
        lines.push(`${indent}- ${who}: [Merged and forwarded messages (nesting limit reached)]`)
        continue
      }
      state.visited.add(child.messageId)
      const hasInlineNested = allItems.some((item) => item.upperMessageId === child.messageId)
      let nestedLines: string[]
      if (hasInlineNested) {
        nestedLines = await expandMergeForwardChildren(
          client,
          child.messageId,
          allItems,
          depth + 1,
          state
        )
      } else {
        try {
          const fetched = await client.getMessageItems(child.messageId)
          nestedLines = await expandMergeForwardChildren(
            client,
            child.messageId,
            fetched,
            depth + 1,
            state
          )
        } catch (error) {
          console.warn('[lark] failed to expand nested merge_forward message', {
            messageId: child.messageId,
            error
          })
          nestedLines = [`${indent}  - [Merged and forwarded messages (could not fetch details)]`]
        }
      }
      lines.push(`${indent}- ${who}: [Merged and forwarded messages]`)
      lines.push(...nestedLines)
      continue
    }
    const body = formatLarkListedMessageBody(child, state.botOpenId)
    lines.push(formatIndentedEntry(who, body, indent))
  }
  return lines
}

export async function expandLarkMergeForward(
  client: Pick<LarkRestClient, 'getMessageItems'>,
  messageId: string,
  options: {
    botOpenId?: string
    maxItems?: number
    maxDepth?: number
    maxChars?: number
    preloadedItems?: readonly LarkListedMessage[]
  } = {}
): Promise<string> {
  const maxItems = options.maxItems ?? MAX_LARK_MERGE_FORWARD_ITEMS
  const maxDepth = options.maxDepth ?? MAX_LARK_MERGE_FORWARD_DEPTH
  const maxChars = options.maxChars ?? MAX_LARK_MERGE_FORWARD_CHARS

  let items: readonly LarkListedMessage[]
  if (options.preloadedItems) {
    items = options.preloadedItems
  } else {
    try {
      items = await client.getMessageItems(messageId)
    } catch (error) {
      console.warn('[lark] failed to expand merge_forward message', { messageId, error })
      return '[Merged and forwarded messages (could not fetch details)]'
    }
  }

  const state: MergeForwardState = {
    count: 0,
    omitted: 0,
    visited: new Set([messageId]),
    maxItems,
    maxDepth,
    botOpenId: options.botOpenId
  }
  const lines = await expandMergeForwardChildren(client, messageId, items, 0, state)
  if (lines.length === 0) {
    return '[Merged and forwarded messages (no items returned)]'
  }
  if (state.omitted > 0) {
    lines.push(`... (${state.omitted} more forwarded message(s) omitted)`)
  }
  return truncateLarkText(`[Merged and forwarded messages]\n${lines.join('\n')}`, maxChars)
}

export async function fetchLarkTopicRootContext(
  client: Pick<LarkRestClient, 'getMessageItems'>,
  rootMessageId: string,
  options: { botOpenId?: string; maxChars?: number } = {}
): Promise<LarkTopicRootContext | null> {
  const maxChars = options.maxChars ?? MAX_LARK_ROOT_CONTEXT_CHARS
  let items: LarkListedMessage[]
  try {
    items = await client.getMessageItems(rootMessageId)
  } catch (error) {
    console.warn('[lark-bridge] failed to fetch topic root message context', {
      rootMessageId,
      error
    })
    return null
  }
  const root = items.find((item) => item.messageId === rootMessageId) ?? items[0]
  if (!root) {
    return null
  }
  const body =
    root.msgType === 'merge_forward'
      ? await expandLarkMergeForward(client, root.messageId, {
          botOpenId: options.botOpenId,
          maxChars,
          preloadedItems: items
        })
      : truncateLarkText(formatLarkListedMessageBody(root, options.botOpenId), maxChars)
  if (!body.trim()) {
    return null
  }
  return {
    text: body,
    ...(root.senderId ? { senderId: root.senderId } : {}),
    ...(root.senderType ? { senderType: root.senderType } : {})
  }
}
