// Zod parameter schemas and response contracts for local zero-cloud `orca lark` CLI RPC methods.
import * as z from 'zod'
import type { ConnectorLarkAppStatus } from '../connector-bot-lark-contract'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { requiredString } from './rpc-param-primitives'

export const BotLarkCliStatus = lazyZodSchema(() =>
  z.object({
    callerSessionId: z.string().min(1).optional(),
    bot: z.string().min(1).optional()
  })
)

export const BotLarkCliChats = lazyZodSchema(() =>
  z.object({
    callerSessionId: z.string().min(1).optional(),
    bot: z.string().min(1).optional(),
    appId: z.string().min(1).optional(),
    search: z.string().min(1).optional()
  })
)

export const BotLarkCliRead = lazyZodSchema(() =>
  z.object({
    callerSessionId: z.string().min(1).optional(),
    bot: z.string().min(1).optional(),
    appId: z.string().min(1).optional(),
    target: requiredString('Missing chatId or threadId'),
    limit: z.number().int().positive().max(50).optional()
  })
)

export const BotLarkCliSend = lazyZodSchema(() =>
  z.object({
    callerSessionId: z.string().min(1).optional(),
    bot: z.string().min(1).optional(),
    appId: z.string().min(1).optional(),
    target: requiredString('Missing target'),
    text: z.string().optional(),
    filePaths: z.array(requiredString('Missing file path')).max(10).optional(),
    mode: z.enum(['card', 'plain']).optional(),
    replyTo: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    replyId: z.string().min(1).optional()
  })
)

export const BotLarkCliReact = lazyZodSchema(() =>
  z.object({
    callerSessionId: z.string().min(1).optional(),
    bot: z.string().min(1).optional(),
    appId: z.string().min(1).optional(),
    messageId: requiredString('Missing messageId'),
    emoji: requiredString('Missing emoji')
  })
)

export const BotLarkCliReply = lazyZodSchema(() =>
  z.object({
    callerSessionId: requiredString('Missing callerSessionId'),
    replyId: requiredString('Missing replyId'),
    text: z.string().optional(),
    filePaths: z.array(requiredString('Missing file path')).max(10).optional()
  })
)

export type LarkCliStatusResult = {
  bot: { id: string; name: string }
  apps: ConnectorLarkAppStatus[]
}

export type LarkCliOwnerTarget = {
  appId: string
  target: 'owner'
  openId: string
  name: string
  ref: string
}

export type LarkCliChatItem = {
  appId: string
  chatId: string
  name: string
  ref: string
}

export type LarkCliThreadItem = {
  appId: string
  threadId: string
  chatId: string
  rootMessageId: string
  updatedAt: number
}

export type LarkCliChatsResult = {
  bot: string
  owners: LarkCliOwnerTarget[]
  chats: LarkCliChatItem[]
  threads: LarkCliThreadItem[]
}

export type LarkCliReadMessage = {
  messageId: string
  msgType: string
  senderId?: string
  senderType?: string
  createTime?: string
  threadId?: string
  rootId?: string
  text: string
  attachmentCount: number
}

export type LarkCliReadResult = {
  appId: string
  containerId: string
  containerIdType: 'chat' | 'thread'
  messages: LarkCliReadMessage[]
  hasMore: boolean
}

export type LarkCliSendResult = {
  appId: string
  target: string
  receiveIdType: 'open_id' | 'chat_id' | 'reply'
  receiveId: string
  messageIds: string[]
  uploadedFiles: { fileName: string; kind: 'image' | 'file'; key: string; messageId: string }[]
  truncatedToReplyMd?: boolean
}

export type LarkCliReactResult = {
  appId: string
  messageId: string
  emojiType: string
  reactionId: string
}

export type LarkCliReplyResult = {
  status: 'posted'
  place: string
  messageIds: string[]
  posts: number
}
