// Shared response and probe types for LarkRestClient.
import type { LarkGroupMsgStatus } from '../../shared/connector-bot-lark-contract'

export type LarkBotInfo = { openId: string; appName: string; activateStatus: number }

export type LarkMessageResult = {
  messageId: string
  threadId?: string
  rootId?: string
  chatId?: string
}

export type LarkChatSummary = { chatId: string; name: string; avatar?: string }

export type LarkChatMember = { openId: string; name: string }

export type LarkListedMessage = {
  messageId: string
  rootId?: string
  parentId?: string
  threadId?: string
  chatId?: string
  msgType: string
  createTime?: string
  senderId?: string
  senderType?: string
  bodyContent?: string
}

export type LarkAccessProbeResult = {
  status: 'connected' | 'pending_admin' | 'auth_error'
  botOpenId?: string
  botName?: string
  groupMsgStatus: LarkGroupMsgStatus
  errorCode?: number | null
}
