// Prompt-injection safety guards, turn-identity scoping, and target whitelist checks.
import { larkMembersOf, type Bot } from '../../shared/bot-types'
import {
  LOOK_AROUND_REFUSAL,
  lookAroundConnectorVerbAllowed,
  REPLY_ONLY_REFUSAL
} from '../bots/bot-look-around-policy'
import {
  turnActsForOwner,
  type BotActingTurn,
  type BotRequestConversation
} from '../bots/bot-request-asker'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readBotTurn } from '../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import type { LarkWorkerDispatchContext } from './lark-cli-caller'
import type { LarkAppRuntimeState } from './lark-host-service'
import { parseLarkConversationExternalId } from './lark-message-text'
import {
  parseLarkMessageRef,
  type ParsedLarkTarget,
  type ResolvedLarkDestination
} from './lark-proactive-target'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'

export { resolveAndGuardLarkMessageDestination } from './lark-message-destination-guard'

const MAX_JOINED_CHAT_PAGES = 5

export type LarkSessionTurnReader = (
  sessionId: string
) => Promise<{ turn: BotActingTurn; conversation: BotRequestConversation | null }>

export type LarkSessionGuardContext = {
  actsForOwner: boolean
  wakingAppId?: string
  wakingChatId?: string
  wakingThreadId?: string
}

export type LarkReadScope = {
  appId?: string
  chatId?: string
  threadId?: string
}

export type LarkSessionGuardInput =
  | {
      runtime: OrcaRuntimeService
      callerSessionId: string
      verb: 'read' | 'write'
      workerDispatch?: LarkWorkerDispatchContext
      stateStore?: Pick<LarkStateStore, 'findThread'>
      readTurn?: undefined
    }
  | {
      runtime: Pick<OrcaRuntimeService, 'lookAround'>
      callerSessionId: string
      verb: 'read' | 'write'
      workerDispatch?: LarkWorkerDispatchContext
      stateStore?: Pick<LarkStateStore, 'findThread'>
      readTurn: LarkSessionTurnReader
    }

function extractWakingScope(
  read: { turn: BotActingTurn; conversation: BotRequestConversation | null },
  stateStore?: Pick<LarkStateStore, 'findThread'>
): Pick<LarkSessionGuardContext, 'wakingAppId' | 'wakingChatId' | 'wakingThreadId'> {
  const scope: Pick<LarkSessionGuardContext, 'wakingAppId' | 'wakingChatId' | 'wakingThreadId'> = {}
  if (read.turn.wokenAt?.source === 'lark') {
    scope.wakingChatId = read.turn.wokenAt.placeId
    const parsedRef = read.turn.wokenAt.messageRef
      ? parseLarkMessageRef(read.turn.wokenAt.messageRef)
      : null
    if (parsedRef) {
      scope.wakingAppId = parsedRef.appId
      scope.wakingChatId = parsedRef.chatId
    }
  }
  if (read.conversation?.source === 'lark') {
    const parsed = parseLarkConversationExternalId(read.conversation.externalId)
    if (parsed) {
      scope.wakingAppId ??= parsed.appId
      if (parsed.containerId.startsWith('omt_')) {
        scope.wakingThreadId = parsed.containerId
        if (!scope.wakingChatId && stateStore) {
          scope.wakingChatId = stateStore.findThread(parsed.appId, {
            threadId: parsed.containerId
          })?.chatId
        }
      } else {
        scope.wakingChatId ??= parsed.containerId
      }
    }
  }
  return scope
}

export async function assertLarkSessionActionAllowed(
  input: LarkSessionGuardInput
): Promise<LarkSessionGuardContext> {
  const { runtime, callerSessionId, verb, workerDispatch, stateStore } = input
  if (runtime.lookAround.botOfTidyUp(callerSessionId)) {
    throw new Error(REPLY_ONLY_REFUSAL)
  }
  const connectorVerb = verb === 'read' ? 'read' : 'post'
  const isLookAround = Boolean(runtime.lookAround.botOfLook(callerSessionId))
  if (isLookAround && !lookAroundConnectorVerbAllowed(connectorVerb, {})) {
    throw new Error(LOOK_AROUND_REFUSAL)
  }
  if (isLookAround && verb === 'read') {
    return { actsForOwner: true }
  }
  let read: { turn: BotActingTurn; conversation: BotRequestConversation | null }
  try {
    read = input.readTurn
      ? await input.readTurn(callerSessionId)
      : await readBotTurn(input.runtime, input.runtime.getOrchestrationDb(), callerSessionId)
  } catch {
    throw new Error('Cannot verify who woke this turn; Feishu / Lark access is refused.')
  }
  const turnOwner = turnActsForOwner(read.turn)
  const dispatchOwner =
    workerDispatch?.stampedAskers != null
      ? turnActsForOwner({ askers: [...workerDispatch.stampedAskers] })
      : true
  const actsForOwner = turnOwner && dispatchOwner
  if (verb === 'write' && !actsForOwner) {
    throw new Error(
      'Proactive Feishu / Lark send and react are refused during turns woken by an external or non-owner sender.'
    )
  }
  return { actsForOwner, ...extractWakingScope(read, stateStore) }
}

/** Converts a non-owner session guard context into a strict read scope; undefined for owner turns. */
export function larkReadScopeOfGuard(guard: LarkSessionGuardContext): LarkReadScope | undefined {
  if (guard.actsForOwner) {
    return undefined
  }
  return {
    appId: guard.wakingAppId,
    chatId: guard.wakingChatId,
    threadId: guard.wakingThreadId
  }
}

export async function isBotInJoinedChat(
  client: Pick<LarkRestClient, 'listChats'>,
  stateStore: Pick<LarkStateStore, 'listThreadsForApp'>,
  appId: string,
  chatId: string
): Promise<boolean> {
  if (stateStore.listThreadsForApp(appId).some((thread) => thread.chatId === chatId)) {
    return true
  }
  let pageToken: string | undefined
  for (let page = 0; page < MAX_JOINED_CHAT_PAGES; page += 1) {
    const listed = await client.listChats({ pageSize: 100, pageToken })
    if (listed.items.some((chat) => chat.chatId === chatId)) {
      return true
    }
    if (!listed.hasMore || !listed.pageToken) {
      break
    }
    pageToken = listed.pageToken
  }
  return false
}

export async function resolveAndGuardLarkDestination(input: {
  bot: Pick<Bot, 'id' | 'name' | 'members'>
  app: Pick<LarkAppRuntimeState, 'appId' | 'ownerOpenId'>
  client: Pick<LarkRestClient, 'listChats'>
  stateStore: Pick<LarkStateStore, 'findThread' | 'listThreadsForApp'>
  target: ParsedLarkTarget
  enforceWhitelist: boolean
  sessionContext?: LarkSessionGuardContext
}): Promise<ResolvedLarkDestination> {
  const { bot, app, client, stateStore, target, enforceWhitelist, sessionContext } = input
  if (target.kind === 'owner') {
    if (!app.ownerOpenId) {
      throw new Error(
        `Owner is not paired yet for Feishu / Lark app "${app.appId}". Complete owner pairing first.`
      )
    }
    return {
      kind: 'open_id',
      receiveIdType: 'open_id',
      receiveId: app.ownerOpenId,
      label: `owner (${app.ownerOpenId})`
    }
  }
  if (target.kind === 'open_id') {
    const isOwner = Boolean(app.ownerOpenId && target.openId === app.ownerOpenId)
    const isMember = larkMembersOf(bot.members, app.appId).some((m) => m.id === target.openId)
    if (enforceWhitelist && !isOwner && !isMember) {
      throw new Error(
        `Refused to send Feishu / Lark message to "${target.openId}": recipient is not the paired owner or an authorized "Who can ask" member.`
      )
    }
    return {
      kind: 'open_id',
      receiveIdType: 'open_id',
      receiveId: target.openId,
      label: target.openId
    }
  }
  if (target.kind === 'thread') {
    const thread = stateStore.findThread(app.appId, { threadId: target.threadId })
    if (!thread) {
      throw new Error(`Unknown Feishu / Lark thread "${target.threadId}" for app "${app.appId}".`)
    }
    return {
      kind: 'thread',
      receiveIdType: 'reply',
      receiveId: thread.rootMessageId,
      chatId: thread.chatId,
      threadId: thread.threadId,
      replyToMessageId: thread.rootMessageId,
      label: `thread ${thread.threadId}`
    }
  }
  if (enforceWhitelist) {
    const matchesWaking =
      sessionContext?.wakingChatId === target.chatId &&
      (!sessionContext.wakingAppId || sessionContext.wakingAppId === app.appId)
    const joined =
      matchesWaking || (await isBotInJoinedChat(client, stateStore, app.appId, target.chatId))
    if (!joined) {
      throw new Error(
        `Refused to send Feishu / Lark message to "${target.chatId}": chat is not a group the bot belongs to or the active waking chat.`
      )
    }
  }
  return {
    kind: 'chat',
    receiveIdType: 'chat_id',
    receiveId: target.chatId,
    chatId: target.chatId,
    label: target.chatId
  }
}
