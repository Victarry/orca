// Shared response types and record parsers for LarkRestClient.
import type { LarkGroupMsgStatus } from '../../shared/connector-bot-lark-contract'
import { asLarkRecord, asLarkString, type LarkRawRecord } from './lark-http-errors'
import type { LarkMessageMention } from './lark-ws-events'

export type LarkBotInfo = { openId: string; appName: string; activateStatus: number }

export type LarkMessageResult = {
  messageId: string
  threadId?: string
  rootId?: string
  chatId?: string
}

export type LarkChatSummary = { chatId: string; name: string; avatar?: string }

export type LarkChatInfo = {
  chatId: string
  chatMode?: string
  ownerId?: string
  name?: string
}

export type LarkChatMember = { openId: string; name: string }

export type LarkListedMessage = {
  messageId: string
  rootId?: string
  parentId?: string
  upperMessageId?: string
  threadId?: string
  chatId?: string
  msgType: string
  createTime?: string
  senderId?: string
  senderType?: string
  bodyContent?: string
  mentions?: LarkMessageMention[]
}

export type LarkAccessProbeResult = {
  status: 'connected' | 'pending_admin' | 'auth_error'
  botOpenId?: string
  botName?: string
  groupMsgStatus: LarkGroupMsgStatus
  errorCode?: number | null
}

export type LarkPageResult<T> = { items: T[]; hasMore: boolean; pageToken?: string }

export function parseLarkMessageResult(data: LarkRawRecord | null): LarkMessageResult {
  return {
    messageId: asLarkString(data?.message_id) ?? '',
    threadId: asLarkString(data?.thread_id),
    rootId: asLarkString(data?.root_id),
    chatId: asLarkString(data?.chat_id)
  }
}

export function parseLarkListedMessage(rec: LarkRawRecord | null): LarkListedMessage | null {
  const messageId = asLarkString(rec?.message_id)
  if (!rec || !messageId) {
    return null
  }
  const sender = asLarkRecord(rec.sender)
  const mentions: LarkMessageMention[] = []
  if (Array.isArray(rec.mentions)) {
    for (const entry of rec.mentions) {
      const m = asLarkRecord(entry)
      const key = asLarkString(m?.key)
      if (!m || !key) {
        continue
      }
      const idRec = asLarkRecord(m.id)
      mentions.push({
        key,
        openId: asLarkString(idRec?.open_id) ?? asLarkString(m.open_id) ?? asLarkString(m.id),
        name: asLarkString(m.name)
      })
    }
  }
  return {
    messageId,
    rootId: asLarkString(rec.root_id),
    parentId: asLarkString(rec.parent_id),
    upperMessageId: asLarkString(rec.upper_message_id),
    threadId: asLarkString(rec.thread_id),
    chatId: asLarkString(rec.chat_id),
    msgType: asLarkString(rec.msg_type) ?? 'text',
    createTime: asLarkString(rec.create_time),
    senderId: asLarkString(sender?.id),
    senderType: asLarkString(sender?.sender_type),
    bodyContent: asLarkString(asLarkRecord(rec.body)?.content),
    ...(mentions.length > 0 ? { mentions } : {})
  }
}

export function mapLarkPageItems<T>(
  data: LarkRawRecord | null,
  mapItem: (rec: LarkRawRecord) => T | null
): LarkPageResult<T> {
  const items: T[] = []
  for (const raw of Array.isArray(data?.items) ? data.items : []) {
    const rec = asLarkRecord(raw)
    const mapped = rec ? mapItem(rec) : null
    if (mapped) {
      items.push(mapped)
    }
  }
  return { items, hasMore: data?.has_more === true, pageToken: asLarkString(data?.page_token) }
}
