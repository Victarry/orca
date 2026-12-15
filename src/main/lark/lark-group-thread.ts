// Group thread anchoring, reply fallback, logical-root queue routing, and root context resolution for LarkBridge.
import { botMemberSource, type Bot } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { isTargetMessageUnavailableError, replyPreferringThread } from './lark-bridge-delivery'
import { buildStatusCard } from './lark-cards'
import type { LarkAppCredential } from './lark-credential-store'
import {
  fetchLarkTopicRootContext,
  toLarkRootContextItem,
  type LarkTopicRootContext
} from './lark-inbound-context'
import { larkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router'
import type { LarkStateStore } from './lark-state-store'

export type ResolvedLarkGroupThread = {
  threadId: string
  rootMessageId: string
  replyTargetMessageId: string
  statusMessageId?: string
  extraContext: ConnectorContextItem[]
  needsRootContextDelivery: boolean
}

export function rememberLarkThreadRoot(
  cache: Map<string, string>,
  appId: string,
  threadId: string,
  rootMessageId: string
): void {
  const key = `${appId}:${threadId}`
  cache.delete(key)
  cache.set(key, rootMessageId)
  if (cache.size > 2_000) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) {
      cache.delete(oldest)
    }
  }
}

export function resolveLarkGroupLogicalRoot(
  routed: LarkRoutedMessage,
  cache: Map<string, string>,
  stateStore: LarkStateStore
): string {
  const appId = routed.app.appId
  const threadId = routed.existingThreadId ?? routed.event.threadId
  const knownRoot =
    routed.existingRootMessageId ??
    routed.event.rootId ??
    (threadId ? cache.get(`${appId}:${threadId}`) : undefined) ??
    (threadId ? stateStore.findThread(appId, { threadId })?.rootMessageId : undefined)
  const logicalRoot = knownRoot ?? routed.event.messageId
  if (threadId) {
    rememberLarkThreadRoot(cache, appId, threadId, logicalRoot)
  }
  return logicalRoot
}

export async function openLarkGroupThread(
  client: LarkRestClient,
  routed: LarkRoutedMessage,
  replyInThreadDisabled: Set<string>
): Promise<{
  threadId: string
  rootMessageId: string
  replyTargetMessageId: string
  statusMessageId?: string
}> {
  const anchorRootMessageId = routed.event.rootId || routed.event.messageId
  const provisionalContainerId = routed.event.threadId ?? anchorRootMessageId
  const provisionalExternalId = larkConversationExternalId(routed.app.appId, provisionalContainerId)
  const buildInitialCard = (externalId: string) =>
    buildStatusCard({
      statusText: 'Thinking…',
      botName: routed.bot.name,
      canStop: true,
      stopValue: { action: 'stop', externalId }
    })
  const replyTo = (targetMessageId: string) =>
    replyPreferringThread(
      (replyInThread) =>
        client.replyMessage({
          messageId: targetMessageId,
          msgType: 'interactive',
          content: buildInitialCard(provisionalExternalId),
          replyInThread
        }),
      replyInThreadDisabled,
      routed.app.appId,
      routed.event.chatId
    )
  let replyTargetMessageId = anchorRootMessageId
  let res
  try {
    res = await replyTo(anchorRootMessageId)
  } catch (error) {
    if (!isTargetMessageUnavailableError(error) || routed.event.messageId === anchorRootMessageId) {
      throw error
    }
    replyTargetMessageId = routed.event.messageId
    res = await replyTo(replyTargetMessageId)
  }
  const threadId = res.threadId ?? routed.event.threadId ?? anchorRootMessageId
  const statusMessageId = res.messageId || undefined
  if (statusMessageId && threadId !== provisionalContainerId) {
    const canonicalExternalId = larkConversationExternalId(routed.app.appId, threadId)
    await client
      .patchCardMessage(statusMessageId, buildInitialCard(canonicalExternalId))
      .catch(() => undefined)
  }
  return { threadId, rootMessageId: anchorRootMessageId, replyTargetMessageId, statusMessageId }
}

function isLarkSenderAuthorized(app: LarkAppCredential, bot: Bot, openId: string): boolean {
  if (app.ownerOpenId && openId === app.ownerOpenId) {
    return true
  }
  return bot.members.some(
    (m) => botMemberSource(m) === 'lark' && m.id === openId && m.workspaceId === app.appId
  )
}

function resolveLarkSenderName(
  app: LarkAppCredential,
  bot: Bot,
  openId: string
): string | undefined {
  if (app.ownerOpenId === openId && app.ownerName) {
    return app.ownerName
  }
  return bot.members.find(
    (m) => botMemberSource(m) === 'lark' && m.id === openId && m.workspaceId === app.appId
  )?.name
}

export async function resolveOrOpenLarkGroupThread(input: {
  routed: LarkRoutedMessage
  client: LarkRestClient
  stateStore: LarkStateStore
  replyInThreadDisabled: Set<string>
  openingThreads: Map<string, Promise<void>>
  pendingRootContexts: Map<string, LarkTopicRootContext>
  isStillActive: () => boolean
  now: () => number
}): Promise<ResolvedLarkGroupThread | null> {
  const {
    routed,
    client,
    stateStore,
    replyInThreadDisabled,
    openingThreads,
    pendingRootContexts,
    isStillActive,
    now
  } = input
  const anchorRootMessageId =
    routed.existingRootMessageId ?? (routed.event.rootId || routed.event.messageId)
  const buildContext = (
    rootContext: LarkTopicRootContext | null | undefined
  ): ConnectorContextItem[] =>
    rootContext
      ? [
          toLarkRootContextItem(rootContext, {
            isSenderAuthorized: (openId) => isLarkSenderAuthorized(routed.app, routed.bot, openId),
            resolveSenderName: (openId) => resolveLarkSenderName(routed.app, routed.bot, openId)
          })
        ]
      : []

  const resolveExisting = async (existing: {
    threadId: string
    rootMessageId: string
    replyMessageId?: string
    rootContextPending?: boolean
  }): Promise<ResolvedLarkGroupThread | null> => {
    const replyTargetMessageId = existing.replyMessageId ?? existing.rootMessageId
    if (!existing.rootContextPending) {
      return {
        threadId: existing.threadId,
        rootMessageId: existing.rootMessageId,
        replyTargetMessageId,
        extraContext: [],
        needsRootContextDelivery: false
      }
    }
    const cacheKey = `${routed.app.appId}:${existing.threadId}`
    let rootContext = pendingRootContexts.get(cacheKey) ?? null
    if (!rootContext) {
      rootContext = await fetchLarkTopicRootContext(client, existing.rootMessageId, {
        botOpenId: routed.app.botOpenId
      })
      if (!isStillActive()) {
        return null
      }
      if (rootContext) {
        pendingRootContexts.set(cacheKey, rootContext)
      }
    }
    return {
      threadId: existing.threadId,
      rootMessageId: existing.rootMessageId,
      replyTargetMessageId,
      extraContext: buildContext(rootContext),
      needsRootContextDelivery: true
    }
  }

  const knownExisting = stateStore.findThread(routed.app.appId, {
    threadId: routed.existingThreadId ?? routed.event.threadId,
    rootMessageId: anchorRootMessageId
  })
  if (knownExisting) {
    return resolveExisting(knownExisting)
  }
  if (routed.existingThreadId) {
    return {
      threadId: routed.existingThreadId,
      rootMessageId: anchorRootMessageId,
      replyTargetMessageId: anchorRootMessageId,
      extraContext: [],
      needsRootContextDelivery: false
    }
  }

  const threadLockKey = routed.event.threadId
    ? `${routed.app.appId}:t:${routed.event.threadId}`
    : null
  const rootLockKey = `${routed.app.appId}:r:${anchorRootMessageId}`
  const inflight =
    (threadLockKey ? openingThreads.get(threadLockKey) : undefined) ??
    openingThreads.get(rootLockKey)
  if (inflight) {
    await inflight.catch(() => undefined)
    if (!isStillActive()) {
      return null
    }
  }
  const existingAfterWait = stateStore.findThread(routed.app.appId, {
    threadId: routed.event.threadId,
    rootMessageId: anchorRootMessageId
  })
  if (existingAfterWait) {
    return resolveExisting(existingAfterWait)
  }

  let releaseLock!: () => void
  const lock = new Promise<void>((resolve) => {
    releaseLock = resolve
  })
  if (threadLockKey) {
    openingThreads.set(threadLockKey, lock)
  }
  openingThreads.set(rootLockKey, lock)
  try {
    const isReplyToOtherRoot = Boolean(
      routed.event.rootId && routed.event.rootId !== routed.event.messageId
    )
    const rootContext = isReplyToOtherRoot
      ? await fetchLarkTopicRootContext(client, routed.event.rootId!, {
          botOpenId: routed.app.botOpenId
        })
      : null
    if (!isStillActive()) {
      return null
    }
    const opened = await openLarkGroupThread(client, routed, replyInThreadDisabled)
    if (!isStillActive()) {
      return null
    }
    stateStore.upsertThread({
      appId: routed.app.appId,
      threadId: opened.threadId,
      rootMessageId: opened.rootMessageId,
      replyMessageId: opened.replyTargetMessageId,
      ...(isReplyToOtherRoot ? { rootContextPending: true } : {}),
      chatId: routed.event.chatId,
      botId: routed.bot.id,
      now: now()
    })
    if (isReplyToOtherRoot && rootContext) {
      pendingRootContexts.set(`${routed.app.appId}:${opened.threadId}`, rootContext)
    }
    return {
      threadId: opened.threadId,
      rootMessageId: opened.rootMessageId,
      replyTargetMessageId: opened.replyTargetMessageId,
      statusMessageId: opened.statusMessageId,
      extraContext: buildContext(rootContext),
      needsRootContextDelivery: isReplyToOtherRoot
    }
  } finally {
    if (threadLockKey && openingThreads.get(threadLockKey) === lock) {
      openingThreads.delete(threadLockKey)
    }
    if (openingThreads.get(rootLockKey) === lock) {
      openingThreads.delete(rootLockKey)
    }
    releaseLock()
  }
}
