// Typed Feishu/Lark Open API client built on plain fetch transport.
import { randomUUID } from 'node:crypto'
import type { LarkRegion } from '../../shared/connector-bot-lark-contract'
import {
  asLarkNumber,
  asLarkRecord,
  asLarkString,
  LarkHttpTransport,
  type LarkApiErrorRecord,
  type LarkBinaryRequestOptions,
  type LarkRawRecord,
  type LarkRestClientOptions
} from './lark-http-transport'
import { classifyProbeError } from './lark-probe-error'
import {
  mapLarkPageItems,
  parseLarkListedMessage,
  parseLarkMessageResult,
  type LarkAccessProbeResult,
  type LarkBotInfo,
  type LarkChatInfo,
  type LarkChatMember,
  type LarkChatSummary,
  type LarkListedMessage,
  type LarkMessageResult,
  type LarkPageResult
} from './lark-rest-types'

export {
  isLarkAuthError,
  isLarkPermissionPendingError,
  isLarkTokenExpiredError,
  LarkApiError,
  LarkAttachmentTooLargeError
} from './lark-http-transport'
export type { LarkApiErrorRecord, LarkBinaryRequestOptions, LarkRestClientOptions }
export type {
  LarkAccessProbeResult,
  LarkBotInfo,
  LarkChatInfo,
  LarkChatMember,
  LarkChatSummary,
  LarkListedMessage,
  LarkMessageResult
} from './lark-rest-types'

type OutboundMsgType = 'text' | 'interactive' | 'file' | 'image' | 'post'

const enc = encodeURIComponent
const toContent = (c: string | LarkRawRecord): string =>
  typeof c === 'string' ? c : JSON.stringify(c)
const pageQuery = (base: Record<string, string>, pageToken?: string): string =>
  new URLSearchParams({ ...base, ...(pageToken ? { page_token: pageToken } : {}) }).toString()

export class LarkRestClient {
  private readonly transport: LarkHttpTransport

  constructor(options: LarkRestClientOptions) {
    this.transport = new LarkHttpTransport(options)
  }

  get appId(): string {
    return this.transport.appId
  }
  get region(): LarkRegion {
    return this.transport.region
  }
  get baseUrl(): string {
    return this.transport.baseUrl
  }
  lastErrors(): LarkApiErrorRecord[] {
    return this.transport.lastErrors()
  }
  getTenantAccessToken(forceRefresh = false): Promise<string> {
    return this.transport.getTenantAccessToken(forceRefresh)
  }
  authedGet(path: string): Promise<LarkRawRecord> {
    return this.transport.authedJson('GET', path)
  }

  async getBotInfo(): Promise<LarkBotInfo> {
    const raw = await this.transport.authedJson('GET', '/open-apis/bot/v3/info')
    const bot = asLarkRecord(raw.bot) ?? asLarkRecord(asLarkRecord(raw.data)?.bot) ?? raw
    return {
      openId: asLarkString(bot.open_id) ?? '',
      appName: asLarkString(bot.app_name) ?? '',
      activateStatus: asLarkNumber(bot.activate_status) ?? 0
    }
  }

  async sendMessage(input: {
    receiveIdType: 'chat_id' | 'open_id'
    receiveId: string
    msgType: OutboundMsgType
    content: string | LarkRawRecord
    uuid?: string
  }): Promise<LarkMessageResult> {
    const path = `/open-apis/im/v1/messages?receive_id_type=${enc(input.receiveIdType)}`
    const body = {
      receive_id: input.receiveId,
      msg_type: input.msgType,
      content: toContent(input.content),
      uuid: input.uuid ?? randomUUID()
    }
    return parseLarkMessageResult(
      asLarkRecord((await this.transport.authedJson('POST', path, body)).data)
    )
  }

  async replyMessage(input: {
    messageId: string
    msgType: OutboundMsgType
    content: string | LarkRawRecord
    replyInThread?: boolean
    uuid?: string
  }): Promise<LarkMessageResult> {
    const path = `/open-apis/im/v1/messages/${enc(input.messageId)}/reply`
    const body = {
      msg_type: input.msgType,
      content: toContent(input.content),
      ...(input.replyInThread ? { reply_in_thread: true } : {}),
      uuid: input.uuid ?? randomUUID()
    }
    return parseLarkMessageResult(
      asLarkRecord((await this.transport.authedJson('POST', path, body)).data)
    )
  }

  async patchCardMessage(messageId: string, card: string | LarkRawRecord): Promise<void> {
    await this.transport.authedJson('PATCH', `/open-apis/im/v1/messages/${enc(messageId)}`, {
      content: toContent(card)
    })
  }

  async deleteMessage(messageId: string): Promise<void> {
    await this.transport.authedJson('DELETE', `/open-apis/im/v1/messages/${enc(messageId)}`)
  }

  async getMessageItems(messageId: string): Promise<LarkListedMessage[]> {
    const res = await this.transport.authedJson(
      'GET',
      `/open-apis/im/v1/messages/${enc(messageId)}`
    )
    const data = asLarkRecord(res.data)
    if (Array.isArray(data?.items)) {
      const items: LarkListedMessage[] = []
      for (const raw of data.items) {
        const parsed = parseLarkListedMessage(asLarkRecord(raw))
        if (parsed) {
          items.push(parsed)
        }
      }
      return items
    }
    const single = parseLarkListedMessage(data)
    return single ? [single] : []
  }

  async getMessage(messageId: string): Promise<LarkListedMessage | null> {
    const items = await this.getMessageItems(messageId)
    return items[0] ?? null
  }

  async listMessages(input: {
    containerId: string
    containerIdType?: 'chat' | 'thread'
    pageSize?: number
    pageToken?: string
    sortType?: 'ByCreateTimeAsc' | 'ByCreateTimeDesc'
  }): Promise<LarkPageResult<LarkListedMessage>> {
    const q = pageQuery(
      {
        container_id_type: input.containerIdType ?? 'chat',
        container_id: input.containerId,
        page_size: String(input.pageSize ?? 20),
        ...(input.sortType ? { sort_type: input.sortType } : {})
      },
      input.pageToken
    )
    const res = await this.transport.authedJson('GET', `/open-apis/im/v1/messages?${q}`)
    return mapLarkPageItems(asLarkRecord(res.data), parseLarkListedMessage)
  }

  async addReaction(messageId: string, emojiType: string): Promise<{ reactionId: string }> {
    const res = await this.transport.authedJson(
      'POST',
      `/open-apis/im/v1/messages/${enc(messageId)}/reactions`,
      { reaction_type: { emoji_type: emojiType } }
    )
    return { reactionId: asLarkString(asLarkRecord(res.data)?.reaction_id) ?? '' }
  }

  async deleteReaction(messageId: string, reactionId: string): Promise<void> {
    await this.transport.authedJson(
      'DELETE',
      `/open-apis/im/v1/messages/${enc(messageId)}/reactions/${enc(reactionId)}`
    )
  }

  async uploadImage(input: { bytes: Buffer; fileName?: string }): Promise<{ imageKey: string }> {
    const form = new FormData()
    form.set('image_type', 'message')
    form.set('image', new Blob([new Uint8Array(input.bytes)]), input.fileName ?? 'image.png')
    const res = await this.transport.authedMultipart('/open-apis/im/v1/images', form)
    return { imageKey: asLarkString(asLarkRecord(res.data)?.image_key) ?? '' }
  }

  async uploadFile(input: {
    fileName: string
    fileType: 'stream' | 'opus' | 'mp4' | 'pdf' | 'doc' | 'xls' | 'ppt'
    bytes: Buffer
  }): Promise<{ fileKey: string }> {
    const form = new FormData()
    form.set('file_type', input.fileType)
    form.set('file_name', input.fileName)
    form.set('file', new Blob([new Uint8Array(input.bytes)]), input.fileName)
    const res = await this.transport.authedMultipart('/open-apis/im/v1/files', form)
    return { fileKey: asLarkString(asLarkRecord(res.data)?.file_key) ?? '' }
  }

  downloadMessageResource(
    input: { messageId: string; fileKey: string; type: 'image' | 'file' } & LarkBinaryRequestOptions
  ): Promise<{ bytes: Buffer; contentType?: string }> {
    return this.transport.authedBinary(
      `/open-apis/im/v1/messages/${enc(input.messageId)}/resources/${enc(input.fileKey)}?type=${enc(input.type)}`,
      input
    )
  }

  async getChatInfo(chatId: string): Promise<LarkChatInfo | null> {
    const res = await this.transport.authedJson(
      'GET',
      `/open-apis/im/v1/chats/${enc(chatId)}?user_id_type=open_id`
    )
    const data = asLarkRecord(res.data)
    if (!data) {
      return null
    }
    return {
      chatId: asLarkString(data.chat_id) ?? chatId,
      chatMode: asLarkString(data.chat_mode),
      ownerId: asLarkString(data.owner_id),
      name: asLarkString(data.name)
    }
  }

  async listChats(
    options: { pageSize?: number; pageToken?: string } = {}
  ): Promise<LarkPageResult<LarkChatSummary>> {
    const q = pageQuery({ page_size: String(options.pageSize ?? 50) }, options.pageToken)
    const res = await this.transport.authedJson('GET', `/open-apis/im/v1/chats?${q}`)
    return mapLarkPageItems(asLarkRecord(res.data), (rec) => {
      const chatId = asLarkString(rec.chat_id)
      return chatId
        ? { chatId, name: asLarkString(rec.name) ?? chatId, avatar: asLarkString(rec.avatar) }
        : null
    })
  }

  async listChatMembers(
    chatId: string,
    options: { pageSize?: number; pageToken?: string } = {}
  ): Promise<LarkPageResult<LarkChatMember>> {
    const q = pageQuery(
      { member_id_type: 'open_id', page_size: String(options.pageSize ?? 100) },
      options.pageToken
    )
    const res = await this.transport.authedJson(
      'GET',
      `/open-apis/im/v1/chats/${enc(chatId)}/members?${q}`
    )
    return mapLarkPageItems(asLarkRecord(res.data), (rec) => {
      const openId = asLarkString(rec.member_id)
      return openId ? { openId, name: asLarkString(rec.name) ?? openId } : null
    })
  }

  async getApplicationCreator(
    appId: string = this.appId
  ): Promise<{ creatorId?: string; appName?: string } | null> {
    try {
      const path = `/open-apis/application/v6/applications/${enc(appId)}?lang=en_us`
      const app = asLarkRecord(
        asLarkRecord((await this.transport.authedJson('GET', path)).data)?.app
      )
      return app
        ? { creatorId: asLarkString(app.creator_id), appName: asLarkString(app.app_name) }
        : null
    } catch {
      return null
    }
  }

  async probeAccess(): Promise<LarkAccessProbeResult> {
    let info: LarkBotInfo
    try {
      info = await this.getBotInfo()
    } catch (error) {
      const failed = classifyProbeError(error, {})
      if (failed) {
        return failed
      }
      throw error
    }
    const id = { botOpenId: info.openId || undefined, botName: info.appName || undefined }
    if (info.activateStatus !== 2) {
      return { status: 'pending_admin', ...id, groupMsgStatus: 'pending_admin' }
    }
    try {
      const chat = (await this.listChats({ pageSize: 1 })).items[0]
      if (!chat) {
        return { status: 'connected', ...id, groupMsgStatus: 'unknown' }
      }
      await this.listMessages({ containerId: chat.chatId, pageSize: 1 })
      return { status: 'connected', ...id, groupMsgStatus: 'active' }
    } catch (error) {
      return (
        classifyProbeError(error, id) ?? { status: 'connected', ...id, groupMsgStatus: 'unknown' }
      )
    }
  }
}
