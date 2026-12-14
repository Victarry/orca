// Bridges LarkRouter events to ExternalConversationSeam with per-conversation ordering and lifecycle cancellation.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  deliverLarkMessage,
  enqueueTurnSlot,
  notifyLarkDispatchFailed,
  openLarkGroupThread,
  recallAnsweredTurnCards,
  releaseTurnSlot,
  type ActiveLarkTurnUi
} from './lark-bridge-delivery'
import {
  answerLarkBridgePrompt,
  cancelLarkBridgeConversation,
  handleLarkBridgeSeamEvent,
  sendRoutedMessageToLarkSeam,
  type LarkBridgeSeamContext
} from './lark-bridge-seam-events'
import { buildStatusCard } from './lark-cards'
import { LARK_HOST_MAX_CONCURRENT_DOWNLOADS, LarkDownloadLimiter } from './lark-download-limiter'
import { prepareOrNotifyLarkInbound, type LarkAttachmentStoreFn } from './lark-inbound-attachments'
import { larkConversationExternalId } from './lark-message-text'
import { LarkReplyDrainer } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingPrompt, LarkRoutedMessage, LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'

export { larkReplyAccount } from './lark-reply-drainer'

const DEFAULT_PATCH_THROTTLE_MS = 3_000

type AppLifecycle = {
  controller: AbortController
  client: LarkRestClient
}

export type LarkBridgeDeps = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  listConnectedAppIds: () => string[]
  getBotNameForApp: (appId: string) => string
  getRouter: () => LarkRouter
  isAuthorizedStillValid?: (routed: LarkRoutedMessage) => boolean
  replyJournal?: () => ConnectorReplyJournal | null
  storeFile?: LarkAttachmentStoreFn
  maxConcurrentDownloads?: number
  now?: () => number
  patchThrottleMs?: number
  outboxRetryBaseMs?: number
}

export class LarkBridge {
  private readonly deps: LarkBridgeDeps
  private readonly now: () => number
  private readonly patchThrottleMs: number
  private readonly turns = new Map<string, ActiveLarkTurnUi[]>()
  private readonly replyInThreadDisabled = new Set<string>()
  private readonly appLifecycles = new Map<string, AppLifecycle>()
  private readonly conversationQueues = new Map<string, Promise<void>>()
  private readonly downloadLimiter: LarkDownloadLimiter
  readonly drainer: LarkReplyDrainer
  private unwatch: (() => void) | null = null

  constructor(deps: LarkBridgeDeps) {
    this.deps = deps
    this.now = deps.now ?? Date.now
    this.patchThrottleMs = deps.patchThrottleMs ?? DEFAULT_PATCH_THROTTLE_MS
    this.downloadLimiter = new LarkDownloadLimiter(
      deps.maxConcurrentDownloads ?? LARK_HOST_MAX_CONCURRENT_DOWNLOADS
    )
    this.drainer = new LarkReplyDrainer({
      stateStore: deps.stateStore,
      getClient: deps.getClient,
      listConnectedAppIds: deps.listConnectedAppIds,
      getBotNameForApp: deps.getBotNameForApp,
      replyJournal: deps.replyJournal,
      replyInThreadDisabled: this.replyInThreadDisabled,
      recallStatusCard: (client, externalId, deliveryIds) =>
        recallAnsweredTurnCards(this.turns, client, externalId, deliveryIds),
      retryBaseMs: deps.outboxRetryBaseMs
    })
  }

  startWatching(): void {
    const seam = this.unwatch ? null : this.deps.seam()
    if (!seam) {
      return
    }
    this.unwatch = seam.watch(this.deps.host(), (event) => {
      void this.handleSeamEvent(event).catch((err: unknown) =>
        console.warn('[lark-bridge] seam event error', err)
      )
    })
  }

  stopWatching(): void {
    for (const lifecycle of this.appLifecycles.values()) {
      lifecycle.controller.abort()
    }
    this.appLifecycles.clear()
    this.unwatch?.()
    this.unwatch = null
    this.turns.clear()
    this.drainer.stop()
  }

  clearApp(appId: string): void {
    const lifecycle = this.appLifecycles.get(appId)
    if (lifecycle) {
      lifecycle.controller.abort()
      this.appLifecycles.delete(appId)
    }
    const prefix = `${appId}:`
    for (const key of this.turns.keys()) {
      if (key.startsWith(prefix)) {
        this.turns.delete(key)
      }
    }
    for (const key of this.replyInThreadDisabled) {
      if (key.startsWith(prefix)) {
        this.replyInThreadDisabled.delete(key)
      }
    }
    this.drainer.clearApp(appId)
  }

  drainReplies(onlyAppId?: string): Promise<void> {
    return this.drainer.drain(onlyAppId)
  }

  /** Synchronously enqueues onto per-conversation FIFO queue to preserve message order. */
  dispatchInbound(routed: LarkRoutedMessage): Promise<void> {
    const client = this.deps.getClient(routed.app.appId)
    if (!client) {
      return Promise.resolve()
    }
    const lifecycle = this.ensureAppLifecycle(routed.app.appId, client)
    const laneKey = `${routed.app.appId}:${routed.event.chatId}:${routed.existingThreadId ?? routed.event.threadId ?? 'p2p'}`
    const prev = this.conversationQueues.get(laneKey) ?? Promise.resolve()
    const task = prev
      .catch(() => undefined)
      .then(() => this.dispatch(routed, lifecycle, client))
      .catch((error: unknown) => {
        if (this.isStillActive(routed, lifecycle, client)) {
          void notifyLarkDispatchFailed(client, routed.event.messageId)
        }
        throw error
      })
    const tail = task.catch(() => undefined)
    this.conversationQueues.set(laneKey, tail)
    void tail.finally(() => {
      if (this.conversationQueues.get(laneKey) === tail) {
        this.conversationQueues.delete(laneKey)
      }
    })
    return task
  }

  private ensureAppLifecycle(appId: string, client: LarkRestClient): AppLifecycle {
    const existing = this.appLifecycles.get(appId)
    if (existing && existing.client === client && !existing.controller.signal.aborted) {
      return existing
    }
    existing?.controller.abort()
    const created: AppLifecycle = { controller: new AbortController(), client }
    this.appLifecycles.set(appId, created)
    return created
  }

  private isStillActive(
    routed: LarkRoutedMessage,
    lifecycle: AppLifecycle,
    expectedClient: LarkRestClient
  ): boolean {
    if (
      lifecycle.controller.signal.aborted ||
      this.appLifecycles.get(routed.app.appId) !== lifecycle ||
      this.deps.getClient(routed.app.appId) !== expectedClient
    ) {
      return false
    }
    return this.deps.isAuthorizedStillValid ? this.deps.isAuthorizedStillValid(routed) : true
  }

  private async dispatch(
    routed: LarkRoutedMessage,
    lifecycle: AppLifecycle,
    client: LarkRestClient
  ): Promise<void> {
    const seam = this.deps.seam()
    if (!seam || !this.isStillActive(routed, lifecycle, client)) {
      return
    }
    const host = this.deps.host()
    const inboundText = await prepareOrNotifyLarkInbound(client, routed, {
      storeFile: this.deps.storeFile,
      ensureHostChat: () => host.chat?.ensure(),
      now: this.now,
      signal: lifecycle.controller.signal,
      acquireDownloadSlot: (signal) => this.downloadLimiter.acquire(signal)
    })
    if (inboundText === null || !this.isStillActive(routed, lifecycle, client)) {
      return
    }
    this.startWatching()
    void client.addReaction(routed.event.messageId, 'EYES').catch(() => undefined)

    let containerId = routed.event.chatId
    let statusMessageId: string | undefined
    let replyToMessageId: string | undefined = routed.event.messageId
    if (routed.isGroup && routed.existingThreadId) {
      containerId = routed.existingThreadId
      replyToMessageId = routed.existingRootMessageId ?? routed.event.messageId
    } else if (routed.isGroup) {
      const opened = await openLarkGroupThread(client, routed, this.replyInThreadDisabled)
      if (!this.isStillActive(routed, lifecycle, client)) {
        return
      }
      containerId = opened.threadId
      statusMessageId = opened.statusMessageId
      this.deps.stateStore.upsertThread({
        appId: routed.app.appId,
        threadId: opened.threadId,
        rootMessageId: routed.event.messageId,
        chatId: routed.event.chatId,
        botId: routed.bot.id,
        now: this.now()
      })
    }

    const externalId = larkConversationExternalId(routed.app.appId, containerId)
    const now = this.now()
    const turn: ActiveLarkTurnUi = {
      appId: routed.app.appId,
      botName: routed.bot.name,
      chatId: routed.event.chatId,
      replyToMessageId: routed.isGroup ? replyToMessageId : undefined,
      isGroup: routed.isGroup,
      deliveryIds: [routed.event.messageId],
      statusMessageId,
      lastPatchedAt: now,
      startedAt: now
    }
    if (!turn.statusMessageId) {
      const card = buildStatusCard({
        statusText: 'Thinking…',
        botName: routed.bot.name,
        canStop: true,
        stopValue: { action: 'stop', externalId }
      })
      turn.statusMessageId = (
        await deliverLarkMessage(client, turn, 'interactive', card, {
          replyInThreadDisabled: this.replyInThreadDisabled
        }).catch(() => null)
      )?.messageId
    }
    if (!this.isStillActive(routed, lifecycle, client)) {
      return
    }
    enqueueTurnSlot(this.turns, client, externalId, turn)

    let delivery
    try {
      delivery = await sendRoutedMessageToLarkSeam({ seam, host, routed, externalId, inboundText })
    } catch (error) {
      await releaseTurnSlot(this.turns, client, externalId, turn, false)
      throw error
    }
    if (delivery.outcome !== 'accepted' || delivery.inTurn) {
      await releaseTurnSlot(this.turns, client, externalId, turn, delivery.outcome === 'accepted')
    }
  }

  private seamCtx(): LarkBridgeSeamContext {
    return {
      seam: this.deps.seam,
      host: this.deps.host,
      stateStore: this.deps.stateStore,
      getClient: this.deps.getClient,
      getRouter: this.deps.getRouter,
      turns: this.turns,
      replyInThreadDisabled: this.replyInThreadDisabled,
      now: this.now,
      patchThrottleMs: this.patchThrottleMs
    }
  }

  answerPrompt(prompt: LarkPendingPrompt, optionId: string, actorOpenId: string): Promise<boolean> {
    return answerLarkBridgePrompt(this.deps, prompt, optionId, actorOpenId)
  }

  cancelConversation(appId: string, externalId: string): Promise<boolean> {
    return cancelLarkBridgeConversation(this.seamCtx(), appId, externalId)
  }

  private handleSeamEvent(event: ConversationSnapshot | ConversationEvent): Promise<void> {
    return handleLarkBridgeSeamEvent(this.seamCtx(), event)
  }
}
