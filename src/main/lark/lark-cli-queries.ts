// Read-only Feishu/Lark query helpers for `orca lark chats` and `orca lark read`.
import type { Bot } from '../../shared/bot-types'
import type {
  LarkCliChatItem,
  LarkCliChatsResult,
  LarkCliOwnerTarget,
  LarkCliReadMessage,
  LarkCliReadResult,
  LarkCliThreadItem
} from '../../shared/rpc-contract/bots-lark-cli-params'
import type { LarkHostService } from './lark-host-service'
import { parseLarkInboundMessage } from './lark-message-text'
import { parseLarkTargetInput, resolveLarkAppAndClient } from './lark-proactive-target'

const MAX_LIST_CHAT_PAGES = 5

export async function listLarkCliChats(input: {
  host: Pick<LarkHostService, 'listAppStates' | 'getRestClient' | 'credentialStore' | 'stateStore'>
  bot: Pick<Bot, 'id' | 'name'>
  appId?: string
  search?: string
}): Promise<LarkCliChatsResult> {
  const { host, bot, appId, search } = input
  const allApps = await host.listAppStates(bot.id)
  const selectedApps = appId ? allApps.filter((entry) => entry.appId === appId) : allApps
  if (appId && selectedApps.length === 0) {
    throw new Error(`Feishu / Lark app "${appId}" is not linked to bot "${bot.name}".`)
  }
  const query = search?.trim().toLowerCase()
  const owners: LarkCliOwnerTarget[] = []
  const chats: LarkCliChatItem[] = []
  const threads: LarkCliThreadItem[] = []
  for (const app of selectedApps) {
    if (app.ownerOpenId) {
      const ownerName = app.ownerName ?? 'Owner'
      if (
        !query ||
        'owner'.includes(query) ||
        ownerName.toLowerCase().includes(query) ||
        app.ownerOpenId.toLowerCase().includes(query)
      ) {
        owners.push({
          appId: app.appId,
          target: 'owner',
          openId: app.ownerOpenId,
          name: ownerName,
          ref: `lark:${app.appId}:owner`
        })
      }
    }
    const { client } = await resolveLarkAppAndClient(host, bot, app.appId)
    let pageToken: string | undefined
    for (let page = 0; page < MAX_LIST_CHAT_PAGES; page += 1) {
      const listed = await client.listChats({ pageSize: 100, pageToken })
      for (const item of listed.items) {
        if (
          !query ||
          item.name.toLowerCase().includes(query) ||
          item.chatId.toLowerCase().includes(query)
        ) {
          chats.push({
            appId: app.appId,
            chatId: item.chatId,
            name: item.name,
            ref: `lark:${app.appId}:${item.chatId}`
          })
        }
      }
      if (!listed.hasMore || !listed.pageToken) {
        break
      }
      pageToken = listed.pageToken
    }
    for (const thread of host.stateStore.listThreadsForApp(app.appId)) {
      if (
        !query ||
        thread.threadId.toLowerCase().includes(query) ||
        thread.chatId.toLowerCase().includes(query)
      ) {
        threads.push({
          appId: app.appId,
          threadId: thread.threadId,
          chatId: thread.chatId,
          rootMessageId: thread.rootMessageId,
          updatedAt: thread.updatedAt
        })
      }
    }
  }
  return { bot: bot.name, owners, chats, threads }
}

export async function readLarkCliMessages(input: {
  host: Pick<LarkHostService, 'listAppStates' | 'getRestClient' | 'credentialStore'>
  bot: Pick<Bot, 'id' | 'name'>
  target: string
  appId?: string
  limit?: number
}): Promise<LarkCliReadResult> {
  const parsed = parseLarkTargetInput(input.target, input.appId)
  if (parsed.kind !== 'chat' && parsed.kind !== 'thread') {
    throw new Error(
      `Cannot read "${input.target}": pass a chat ID (oc_...) or thread ID (omt_...).`
    )
  }
  const { app, client } = await resolveLarkAppAndClient(input.host, input.bot, parsed.appId)
  const containerId = parsed.kind === 'thread' ? parsed.threadId : parsed.chatId
  const containerIdType = parsed.kind === 'thread' ? 'thread' : 'chat'
  const listed = await client.listMessages({
    containerId,
    containerIdType,
    pageSize: input.limit ?? 20
  })
  const messages: LarkCliReadMessage[] = listed.items.map((item) => {
    const decoded = parseLarkInboundMessage(item.msgType, item.bodyContent ?? '', [])
    return {
      messageId: item.messageId,
      msgType: item.msgType,
      ...(item.senderId ? { senderId: item.senderId } : {}),
      ...(item.senderType ? { senderType: item.senderType } : {}),
      ...(item.createTime ? { createTime: item.createTime } : {}),
      ...(item.threadId ? { threadId: item.threadId } : {}),
      ...(item.rootId ? { rootId: item.rootId } : {}),
      text: decoded.text,
      attachmentCount: decoded.attachments.length
    }
  })
  return {
    appId: app.appId,
    containerId,
    containerIdType,
    messages,
    hasMore: listed.hasMore
  }
}
