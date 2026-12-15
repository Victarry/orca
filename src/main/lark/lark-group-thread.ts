// Group thread anchoring, concurrent open deduplication, and topic root context resolution for LarkBridge.
import { openLarkGroupThread } from './lark-bridge-delivery'
import { fetchLarkTopicRootContext } from './lark-inbound-context'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router'
import type { LarkStateStore } from './lark-state-store'

export type ResolvedLarkGroupThread = {
  threadId: string
  rootMessageId: string
  statusMessageId?: string
  rootContext?: string
}

export async function resolveOrOpenLarkGroupThread(input: {
  routed: LarkRoutedMessage
  client: LarkRestClient
  stateStore: LarkStateStore
  replyInThreadDisabled: Set<string>
  openingThreads: Map<string, Promise<void>>
  isStillActive: () => boolean
  now: () => number
}): Promise<ResolvedLarkGroupThread | null> {
  const { routed, client, stateStore, replyInThreadDisabled, openingThreads, isStillActive, now } =
    input
  const anchorRootMessageId =
    routed.existingRootMessageId ?? (routed.event.rootId || routed.event.messageId)
  if (routed.existingThreadId) {
    return { threadId: routed.existingThreadId, rootMessageId: anchorRootMessageId }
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
  const existing = stateStore.findThread(routed.app.appId, {
    threadId: routed.event.threadId,
    rootMessageId: anchorRootMessageId
  })
  if (existing) {
    return { threadId: existing.threadId, rootMessageId: existing.rootMessageId }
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
    const rootContext =
      routed.event.rootId && routed.event.rootId !== routed.event.messageId
        ? ((await fetchLarkTopicRootContext(client, routed.event.rootId, {
            botOpenId: routed.app.botOpenId
          })) ?? undefined)
        : undefined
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
      chatId: routed.event.chatId,
      botId: routed.bot.id,
      now: now()
    })
    return {
      threadId: opened.threadId,
      rootMessageId: opened.rootMessageId,
      statusMessageId: opened.statusMessageId,
      ...(rootContext ? { rootContext } : {})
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
