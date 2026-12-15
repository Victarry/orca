// Read-only Feishu/Lark query helpers for `orca lark chats` and `orca lark read` with exact container scoping.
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
import type { LarkReadScope } from './lark-proactive-guard'
import { parseLarkTargetInput, resolveLarkAppAndClient } from './lark-proactive-target'

const MAX_LIST_CHAT_PAGES = 5

async function listScopedChats(input: {
  host: Pick<LarkHostService, 'listAppStates' | 'getRestClient' | 'credentialStore' | 'stateStore'>
  bot: Pick<Bot, 'id' | 'name'>
  scope: LarkReadScope
  appId?: string
  query?: string
}): Promise<LarkCliChatsResult> {
  const { host, bot, scope, appId, query } = input
  if (scope.kind === 'none') {
    if (appId) {
      throw new Error(
        `Refused: cannot inspect Feishu / Lark app "${appId}" during a non-owner turn.`
      )
    }
    return { bot: bot.name, owners: [], chats: [], threads: [] }
  }
  if (appId && appId !== scope.appId) {
    throw new Error(
      `Refused: cannot inspect Feishu / Lark app "${appId}" during a non-owner turn bound to "${scope.appId}".`
    )
  }
  const allApps = await host.listAppStates(bot.id)
  const scopedApp = allApps.find((entry) => entry.appId === scope.appId)
  if (!scopedApp) {
    return { bot: bot.name, owners: [], chats: [], threads: [] }
  }

  if (scope.kind === 'thread') {
    const thread = host.stateStore.findThread(scope.appId, { threadId: scope.threadId })
    const threads: LarkCliThreadItem[] = []
    const item: LarkCliThreadItem = thread
      ? {
          appId: scope.appId,
          threadId: thread.threadId,
          chatId: thread.chatId,
          rootMessageId: thread.rootMessageId,
          updatedAt: thread.updatedAt
        }
      : {
          appId: scope.appId,
          threadId: scope.threadId,
          chatId: scope.parentChatId ?? '',
          rootMessageId: '',
          updatedAt: 0
        }
    if (
      !query ||
      item.threadId.toLowerCase().includes(query) ||
      item.chatId.toLowerCase().includes(query)
    ) {
      threads.push(item)
    }
    // Thread-scoped non-owner turns never expose the parent group chat as a readable container.
    return { bot: bot.name, owners: [], chats: [], threads }
  }

  const chats: LarkCliChatItem[] = []
  let chatName = scope.chatId
  try {
    const { client } = await resolveLarkAppAndClient(host, bot, scope.appId)
    const info = await client.getChatInfo?.(scope.chatId).catch(() => null)
    if (info?.name) {
      chatName = info.name
    }
  } catch {
    // Fall back to the waking chat ID without enumerating other chats.
  }
  if (
    !query ||
    chatName.toLowerCase().includes(query) ||
    scope.chatId.toLowerCase().includes(query)
  ) {
    chats.push({
      appId: scope.appId,
      chatId: scope.chatId,
      name: chatName,
      ref: `lark:${scope.appId}:${scope.chatId}`,
      autoReply: scopedApp.autoReplyChatIds.includes(scope.chatId)
    })
  }
  return { bot: bot.name, owners: [], chats, threads: [] }
}

export async function listLarkCliChats(input: {
  host: Pick<LarkHostService, 'listAppStates' | 'getRestClient' | 'credentialStore' | 'stateStore'>
  bot: Pick<Bot, 'id' | 'name'>
  appId?: string
  search?: string
  readScope?: LarkReadScope
}): Promise<LarkCliChatsResult> {
  const { host, bot, appId, search, readScope } = input
  const query = search?.trim().toLowerCase()
  if (readScope) {
    return listScopedChats({ host, bot, scope: readScope, appId, query })
  }
  const allApps = await host.listAppStates(bot.id)
  const selectedApps = appId ? allApps.filter((entry) => entry.appId === appId) : allApps
  if (appId && selectedApps.length === 0) {
    throw new Error(`Feishu / Lark app "${appId}" is not linked to bot "${bot.name}".`)
  }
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
    const autoReplySet = new Set(app.autoReplyChatIds ?? [])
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
            ref: `lark:${app.appId}:${item.chatId}`,
            autoReply: autoReplySet.has(item.chatId)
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
  host: Pick<LarkHostService, 'listAppStates' | 'getRestClient' | 'credentialStore'> &
    Partial<Pick<LarkHostService, 'stateStore'>>
  bot: Pick<Bot, 'id' | 'name'>
  target: string
  appId?: string
  limit?: number
  readScope?: LarkReadScope
}): Promise<LarkCliReadResult> {
  const parsed = parseLarkTargetInput(input.target, input.appId)
  if (parsed.kind !== 'chat' && parsed.kind !== 'thread') {
    throw new Error(
      `Cannot read "${input.target}": pass a chat ID (oc_...) or thread ID (omt_...).`
    )
  }
  let effectiveAppId = parsed.appId
  if (input.readScope) {
    const scope = input.readScope
    if (scope.kind === 'none') {
      throw new Error(
        'Refused: non-owner turns may only read the Feishu / Lark conversation that woke them.'
      )
    }
    if (effectiveAppId && effectiveAppId !== scope.appId) {
      throw new Error(
        `Refused: cannot read Feishu / Lark app "${effectiveAppId}" during a non-owner turn bound to "${scope.appId}".`
      )
    }
    effectiveAppId = scope.appId
    if (scope.kind === 'thread') {
      if (parsed.kind !== 'thread' || parsed.threadId !== scope.threadId) {
        throw new Error(
          `Refused: cannot read "${input.target}" outside the active waking Feishu / Lark thread "${scope.threadId}".`
        )
      }
    } else if (parsed.kind !== 'chat' || parsed.chatId !== scope.chatId) {
      throw new Error(
        `Refused: cannot read "${input.target}" outside the active waking Feishu / Lark conversation.`
      )
    }
  }
  const { app, client } = await resolveLarkAppAndClient(input.host, input.bot, effectiveAppId)
  const containerId = parsed.kind === 'thread' ? parsed.threadId : parsed.chatId
  const containerIdType = parsed.kind === 'thread' ? 'thread' : 'chat'
  const listed = await client.listMessages({
    containerId,
    containerIdType,
    pageSize: input.limit ?? 20,
    sortType: 'ByCreateTimeDesc'
  })
  // Feishu returns newest-first with ByCreateTimeDesc; reverse to chronological ascending order for display.
  const chronological = listed.items.toReversed()
  const messages: LarkCliReadMessage[] = chronological.map((item) => {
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
