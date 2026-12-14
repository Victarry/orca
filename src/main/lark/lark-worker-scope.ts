// Frozen Feishu/Lark waking-container scope derivation and stamping for worker dispatches.
import {
  actsForOwner,
  type BotRequestAsker,
  type BotRequestPerson
} from '../../shared/bots/bot-acts-for'
import type { BotActingTurn, BotRequestConversation } from '../bots/bot-request-asker'
import { botOfSession } from '../bots/bot-session-tabs'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { sessionCallerOf } from '../runtime/orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationEntryCaller } from '../runtime/orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../runtime/orchestration/db/orchestration-records'
import { readBotTurn } from '../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import { parseLarkConversationExternalId } from './lark-message-text'
import { parseLarkMessageRef } from './lark-proactive-target'
import type { LarkStateStore } from './lark-state-store'

export type LarkStampedPersonAsker = BotRequestPerson & {
  messageRef?: string
  externalId?: string
  placeId?: string
  threadId?: string
  turnRootItemId?: string
}

export type LarkStampedAsker = BotRequestAsker | LarkStampedPersonAsker

export type LarkReadScope =
  | { kind: 'none' }
  | { kind: 'chat'; appId: string; chatId: string }
  | { kind: 'thread'; appId: string; threadId: string; parentChatId?: string }

export type LarkWakingScope = {
  wakingAppId?: string
  wakingChatId?: string
  wakingThreadId?: string
}

export function extractWakingScopeFromTurn(
  read: { turn: BotActingTurn; conversation: BotRequestConversation | null },
  stateStore?: Pick<LarkStateStore, 'findThread'>
): LarkWakingScope {
  const scope: LarkWakingScope = {}
  if (read.turn.wokenAt?.source === 'lark') {
    if (read.turn.wokenAt.placeId.startsWith('omt_')) {
      scope.wakingThreadId = read.turn.wokenAt.placeId
    } else if (read.turn.wokenAt.placeId.startsWith('oc_')) {
      scope.wakingChatId = read.turn.wokenAt.placeId
    }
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
      } else if (parsed.containerId.startsWith('oc_')) {
        scope.wakingChatId ??= parsed.containerId
      }
    }
  }
  return scope
}

/** Converts waking scope metadata into an exact container read scope (thread never admits parent chat). */
export function buildExactLarkReadScope(scope: LarkWakingScope): LarkReadScope {
  if (!scope.wakingAppId) {
    return { kind: 'none' }
  }
  if (scope.wakingThreadId) {
    return {
      kind: 'thread',
      appId: scope.wakingAppId,
      threadId: scope.wakingThreadId,
      ...(scope.wakingChatId ? { parentChatId: scope.wakingChatId } : {})
    }
  }
  if (scope.wakingChatId) {
    return { kind: 'chat', appId: scope.wakingAppId, chatId: scope.wakingChatId }
  }
  return { kind: 'none' }
}

function scopeOfLarkAsker(
  asker: LarkStampedPersonAsker,
  stateStore?: Pick<LarkStateStore, 'findThread'>
): LarkReadScope {
  let appId: string | undefined = asker.workspaceId ?? undefined
  let chatId: string | undefined
  let threadId: string | undefined

  if (asker.messageRef) {
    const parsedRef = parseLarkMessageRef(asker.messageRef)
    if (parsedRef) {
      appId = parsedRef.appId
      chatId = parsedRef.chatId
    }
  }
  if (asker.externalId) {
    const parsedExt = parseLarkConversationExternalId(asker.externalId)
    if (parsedExt) {
      appId ??= parsedExt.appId
      if (parsedExt.containerId.startsWith('omt_')) {
        threadId = parsedExt.containerId
      } else if (parsedExt.containerId.startsWith('oc_')) {
        chatId ??= parsedExt.containerId
      }
    }
  }
  if (asker.threadId?.startsWith('omt_')) {
    threadId = asker.threadId
  }
  if (asker.placeId?.startsWith('omt_')) {
    threadId ??= asker.placeId
  } else if (asker.placeId?.startsWith('oc_')) {
    chatId ??= asker.placeId
  }
  if (appId && threadId && !chatId && stateStore) {
    chatId = stateStore.findThread(appId, { threadId })?.chatId
  }
  return buildExactLarkReadScope({
    wakingAppId: appId,
    wakingChatId: chatId,
    wakingThreadId: threadId
  })
}

function sameReadScope(left: LarkReadScope, right: LarkReadScope): boolean {
  if (left.kind !== right.kind) {
    return false
  }
  if (left.kind === 'none') {
    return true
  }
  if (left.kind === 'chat' && right.kind === 'chat') {
    return left.appId === right.appId && left.chatId === right.chatId
  }
  return (
    left.kind === 'thread' &&
    right.kind === 'thread' &&
    left.appId === right.appId &&
    left.threadId === right.threadId
  )
}

/**
 * Derives a worker's frozen Lark read scope solely from its stamped askers — never from the
 * creator's current Home Chat turn. Conflicting or missing container stamps fail closed (`none`).
 */
export function deriveFrozenWorkerLarkScope(
  stampedAskers: readonly LarkStampedAsker[] | null,
  stateStore?: Pick<LarkStateStore, 'findThread'>
): { readScope: LarkReadScope; waking: LarkWakingScope } {
  if (!stampedAskers || stampedAskers.length === 0) {
    return { readScope: { kind: 'none' }, waking: {} }
  }
  const larkAskers = stampedAskers.filter(
    (entry): entry is LarkStampedPersonAsker => entry.kind === 'person' && entry.source === 'lark'
  )
  if (larkAskers.length === 0) {
    return { readScope: { kind: 'none' }, waking: {} }
  }
  let resolved: Exclude<LarkReadScope, { kind: 'none' }> | null = null
  for (const asker of larkAskers) {
    const next = scopeOfLarkAsker(asker, stateStore)
    if (next.kind === 'none') {
      return { readScope: { kind: 'none' }, waking: {} }
    }
    if (resolved && !sameReadScope(resolved, next)) {
      return { readScope: { kind: 'none' }, waking: {} }
    }
    resolved = next
  }
  if (!resolved) {
    return { readScope: { kind: 'none' }, waking: {} }
  }
  return {
    readScope: resolved,
    waking:
      resolved.kind === 'thread'
        ? {
            wakingAppId: resolved.appId,
            wakingThreadId: resolved.threadId,
            ...(resolved.parentChatId ? { wakingChatId: resolved.parentChatId } : {})
          }
        : { wakingAppId: resolved.appId, wakingChatId: resolved.chatId }
  }
}

/** Stamps a bot chat's active Lark turn askers + container onto a freshly created worker Dispatch. */
export async function freezeLarkWorkerDispatchScope(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  callerSession: OrchestrationEntryCaller | undefined,
  helperCreator: DispatchContextRow | undefined
): Promise<void> {
  // Sub-workers inherit their parent dispatch's already-frozen `acts_for` via SQLite insert.
  if (helperCreator) {
    return
  }
  const verified = sessionCallerOf(callerSession)
  if (!verified || !runtime.bots.enabled() || !botOfSession(runtime.bots, verified.sessionId)) {
    return
  }
  let read: Awaited<ReturnType<typeof readBotTurn>>
  try {
    read = await readBotTurn(runtime, db, verified.sessionId)
  } catch {
    return
  }
  const scope = extractWakingScopeFromTurn(read, runtime.larkHost?.stateStore)
  const isLarkTurn =
    Boolean(scope.wakingAppId) ||
    read.turn.wokenAt?.source === 'lark' ||
    read.conversation?.source === 'lark'
  if (!isLarkTurn && actsForOwner(read.turn.askers)) {
    return
  }
  const externalId =
    scope.wakingAppId && scope.wakingThreadId
      ? `${scope.wakingAppId}:${scope.wakingThreadId}`
      : scope.wakingAppId && scope.wakingChatId
        ? `${scope.wakingAppId}:${scope.wakingChatId}`
        : undefined
  const turnRootItemId = read.turn.rootItemId ?? read.turn.turnItemId ?? undefined
  const frozenAskers: LarkStampedAsker[] = read.turn.askers.map((asker) => {
    if (asker.kind !== 'person' || asker.source !== 'lark') {
      return asker
    }
    return {
      ...asker,
      workspaceId: scope.wakingAppId ?? asker.workspaceId,
      ...(read.turn.wokenAt?.messageRef ? { messageRef: read.turn.wokenAt.messageRef } : {}),
      ...(externalId ? { externalId } : {}),
      ...(scope.wakingChatId ? { placeId: scope.wakingChatId } : {}),
      ...(scope.wakingThreadId ? { threadId: scope.wakingThreadId } : {}),
      ...(turnRootItemId ? { turnRootItemId } : {})
    }
  })
  try {
    db.db
      .prepare('UPDATE dispatch_contexts SET acts_for = ? WHERE id = ?')
      .run(JSON.stringify(frozenAskers), dispatchId)
  } catch {
    // Non-fatal in minimal test stubs without a live SQLite handle.
  }
}
