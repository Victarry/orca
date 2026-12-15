// Actual-message destination verification for Feishu/Lark `--reply-to` and `cliReact` (fail-closed).
import { larkMembersOf, type Bot } from '../../shared/bot-types'
import type { LarkAppRuntimeState } from './lark-host-service'
import { isBotInJoinedChat, type LarkSessionGuardContext } from './lark-proactive-guard'
import type { ParsedLarkTarget, ResolvedLarkDestination } from './lark-proactive-target'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'

async function verifyP2pDmPartner(
  client: Partial<Pick<LarkRestClient, 'getChatInfo' | 'listChatMembers'>>,
  app: Pick<LarkAppRuntimeState, 'botOpenId'>,
  chatId: string
): Promise<string | null> {
  if (!client.getChatInfo || !client.listChatMembers) {
    return null
  }
  const info = await client.getChatInfo(chatId).catch(() => null)
  if (!info || info.chatMode !== 'p2p') {
    return null
  }
  const members = await client.listChatMembers(chatId, { pageSize: 20 }).catch(() => null)
  if (!members) {
    return null
  }
  const partners = members.items.filter((m) => !app.botOpenId || m.openId !== app.botOpenId)
  return partners.length === 1 ? partners[0]!.openId : null
}

function isAuthorizedPersonOpenId(
  bot: Pick<Bot, 'members'>,
  app: Pick<LarkAppRuntimeState, 'appId' | 'ownerOpenId'>,
  openId: string
): boolean {
  if (app.ownerOpenId && openId === app.ownerOpenId) {
    return true
  }
  return larkMembersOf(bot.members, app.appId).some((m) => m.id === openId)
}

/** Verifies the actual chat/thread of a target `messageId` for `--reply-to` and `cliReact` (fail-closed). */
export async function resolveAndGuardLarkMessageDestination(input: {
  bot: Pick<Bot, 'id' | 'name' | 'members'>
  app: Pick<LarkAppRuntimeState, 'appId' | 'ownerOpenId' | 'botOpenId'>
  client: Pick<LarkRestClient, 'listChats'> &
    Partial<Pick<LarkRestClient, 'getMessage' | 'getChatInfo' | 'listChatMembers'>>
  stateStore: Pick<LarkStateStore, 'findThread' | 'listThreadsForApp'>
  messageId: string
  nominalTarget?: ParsedLarkTarget
  enforceWhitelist: boolean
  sessionContext?: LarkSessionGuardContext
}): Promise<ResolvedLarkDestination> {
  const {
    bot,
    app,
    client,
    stateStore,
    messageId,
    nominalTarget,
    enforceWhitelist,
    sessionContext
  } = input
  if (!client.getMessage) {
    throw new Error(
      `Refused: cannot verify the destination chat of Feishu / Lark message "${messageId}".`
    )
  }
  const msg = await client.getMessage(messageId).catch(() => null)
  if (!msg?.chatId) {
    throw new Error(
      `Refused: unable to prove which chat Feishu / Lark message "${messageId}" belongs to.`
    )
  }
  const actualChatId = msg.chatId
  const actualThreadId = msg.threadId
  let resolvedThreadId = actualThreadId
  let strictThread = false
  let verifiedDmPartner: string | null | undefined

  if (nominalTarget) {
    if (nominalTarget.kind === 'chat' && nominalTarget.chatId !== actualChatId) {
      throw new Error(
        `Refused: target chat "${nominalTarget.chatId}" does not match reply-to message "${messageId}" in chat "${actualChatId}".`
      )
    }
    if (nominalTarget.kind === 'thread') {
      const thread = stateStore.findThread(app.appId, { threadId: nominalTarget.threadId })
      const matchesThread =
        actualThreadId === nominalTarget.threadId ||
        (thread !== null &&
          (thread.rootMessageId === messageId || thread.replyMessageId === messageId) &&
          thread.chatId === actualChatId)
      if (!matchesThread || (thread && thread.chatId !== actualChatId)) {
        throw new Error(
          `Refused: target thread "${nominalTarget.threadId}" does not match reply-to message "${messageId}" in chat "${actualChatId}".`
        )
      }
      // Preserve explicit thread binding even when Feishu getMessage omits thread_id on the root message.
      resolvedThreadId = nominalTarget.threadId
      strictThread = true
    }
    if (nominalTarget.kind === 'owner' || nominalTarget.kind === 'open_id') {
      const expectedOpenId = nominalTarget.kind === 'owner' ? app.ownerOpenId : nominalTarget.openId
      if (!expectedOpenId) {
        throw new Error(
          `Owner is not paired yet for Feishu / Lark app "${app.appId}". Complete owner pairing first.`
        )
      }
      verifiedDmPartner = await verifyP2pDmPartner(client, app, actualChatId)
      if (verifiedDmPartner !== expectedOpenId) {
        throw new Error(
          `Refused: target "${nominalTarget.kind === 'owner' ? 'owner' : nominalTarget.openId}" does not match reply-to message "${messageId}" in chat "${actualChatId}".`
        )
      }
    }
  }

  if (enforceWhitelist) {
    const matchesWaking =
      sessionContext?.wakingChatId === actualChatId &&
      (!sessionContext.wakingAppId || sessionContext.wakingAppId === app.appId)
    let allowed =
      matchesWaking || (await isBotInJoinedChat(client, stateStore, app.appId, actualChatId))
    if (!allowed) {
      if (verifiedDmPartner === undefined) {
        verifiedDmPartner = await verifyP2pDmPartner(client, app, actualChatId)
      }
      if (verifiedDmPartner && isAuthorizedPersonOpenId(bot, app, verifiedDmPartner)) {
        allowed = true
      }
    }
    if (!allowed) {
      throw new Error(
        `Refused: message "${messageId}" belongs to unauthorized chat "${actualChatId}".`
      )
    }
  }

  if (resolvedThreadId) {
    return {
      kind: 'thread',
      receiveIdType: 'reply',
      receiveId: messageId,
      chatId: actualChatId,
      threadId: resolvedThreadId,
      replyToMessageId: messageId,
      ...(strictThread ? { strictThread: true } : {}),
      label: `thread ${resolvedThreadId} (${actualChatId})`
    }
  }
  return {
    kind: 'chat',
    receiveIdType: 'chat_id',
    receiveId: actualChatId,
    chatId: actualChatId,
    label: actualChatId
  }
}
