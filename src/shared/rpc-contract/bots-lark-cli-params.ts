// Zod parameter schemas and response contracts for local zero-cloud `orca lark` CLI RPC methods.
import * as z from 'zod'
import type { LarkGroupMsgStatus, LarkRegion } from '../connector-bot-lark-contract'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { requiredString } from './rpc-param-primitives'

export const LARK_CLI_MAX_FILE_BYTES = 20 * 1024 * 1024
export const LARK_CLI_MAX_TOTAL_SEND_BYTES = 20 * 1024 * 1024
export const LARK_CLI_MAX_CHUNK_BYTES = 384 * 1024
export const LARK_CLI_MAX_CHUNKS_PER_UPLOAD = 64
export const LARK_CLI_MAX_CHUNK_BASE64_CHARS = Math.ceil(LARK_CLI_MAX_CHUNK_BYTES / 3) * 4
export const LARK_CLI_MAX_INLINE_TOTAL_BYTES = 384 * 1024
export const LARK_CLI_MAX_FILES_PER_SEND = 10

/** Lark CLI RPC methods whose calling session / terminal worker identity the host verifies. */
export const LARK_CLI_RPC_METHOD_NAMES = [
  'bots.lark.cliStatus',
  'bots.lark.cliChats',
  'bots.lark.cliRead',
  'bots.lark.cliSend',
  'bots.lark.cliReact',
  'bots.lark.cliReply',
  'bots.lark.cliUploadChunk'
] as const

const boundedString = (message: string, max: number) => z.string().trim().min(1, message).max(max)

export const LarkCliFileInput = lazyZodSchema(() =>
  z.union([
    z.object({
      fileName: boundedString('Missing file name', 255),
      contentBase64: z.string().min(1).max(LARK_CLI_MAX_CHUNK_BASE64_CHARS)
    }),
    z.object({
      fileName: boundedString('Missing file name', 255),
      uploadId: boundedString('Missing uploadId', 128)
    }),
    z.object({
      fileName: boundedString('Missing file name', 255),
      sessionAttachmentId: boundedString('Missing sessionAttachmentId', 128)
    })
  ])
)
export type LarkCliFileInputValue = z.infer<typeof LarkCliFileInput>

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
    files: z.array(LarkCliFileInput).max(LARK_CLI_MAX_FILES_PER_SEND).optional(),
    filePaths: z
      .array(requiredString('Missing file path'))
      .max(LARK_CLI_MAX_FILES_PER_SEND)
      .optional(),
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
    replyTicket: boundedString('Missing replyTicket', 128),
    replyId: requiredString('Missing replyId'),
    text: z.string().optional(),
    files: z.array(LarkCliFileInput).max(LARK_CLI_MAX_FILES_PER_SEND).optional(),
    filePaths: z
      .array(requiredString('Missing file path'))
      .max(LARK_CLI_MAX_FILES_PER_SEND)
      .optional()
  })
)

export const BotLarkCliUploadChunk = lazyZodSchema(() =>
  z.object({
    callerSessionId: z.string().min(1).optional(),
    bot: z.string().min(1).optional(),
    uploadId: boundedString('Missing uploadId', 128),
    fileName: boundedString('Missing file name', 255),
    totalBytes: z.number().int().positive().max(LARK_CLI_MAX_FILE_BYTES),
    offset: z.number().int().nonnegative().max(LARK_CLI_MAX_FILE_BYTES),
    contentBase64: z.string().min(1).max(LARK_CLI_MAX_CHUNK_BASE64_CHARS)
  })
)

/** Explicit safe subset for workspace-level `bots.lark.cliStatus`; never includes `pairingCode`. */
export type LarkCliAppStatus = {
  appId: string
  region: LarkRegion
  wsState: 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'failed'
  ownerOpenId?: string
  ownerName?: string
  botOpenId?: string
  tenantName?: string
  groupMsgStatus?: LarkGroupMsgStatus
  autoReplyChatIds: string[]
  connectedAt?: number
  pendingPairing: boolean
}

export type LarkCliStatusResult = {
  bot: { id: string; name: string }
  apps: LarkCliAppStatus[]
  /** Trusted workspace/bot-home/own-scratch roots returned only for verified bot/worker sessions. */
  allowedFileRoots?: string[]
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
  autoReply: boolean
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
  threadId?: string
  messageIds: string[]
  uploadedFiles: { fileName: string; kind: 'image' | 'file'; key: string; messageId: string }[]
  truncatedToReplyMd?: boolean
}

export type LarkCliReactResult = {
  appId: string
  chatId?: string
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

export type LarkCliUploadChunkResult = {
  uploadId: string
  receivedBytes: number
  complete: boolean
}
