// Drains filled Feishu/Lark rows from Orca's shared journal reply outbox with bounded backoff retry.
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { LarkDeliveryTarget } from './lark-bridge-delivery'
import { parseLarkConversationExternalId } from './lark-message-text'
import {
  deliverLarkReplyGroup,
  type FilledLarkReplyRow,
  type LarkReplyDeliveryProgress
} from './lark-reply-group-delivery'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import type { PendingLarkStatusCard } from './lark-status-card-handoff'

const OUTBOX_PAGE_SIZE = 50
const OUTBOX_RETRY_BASE_MS = 1_000
const OUTBOX_RETRY_MAX_MS = 30_000
const MAX_DELIVERY_PROGRESS_ENTRIES = 500

export const larkReplyAccount = (appId: string): string => `lark:${appId}`

export type LarkReplyDrainerDeps = {
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  listConnectedAppIds: () => string[]
  getBotNameForApp: (appId: string) => string
  replyJournal?: () => ConnectorReplyJournal | null
  replyInThreadDisabled: Set<string>
  /** Atomically claims all status cards belonging to these delivery ids for in-place PATCH. */
  claimStatusCards: (externalId: string, deliveryIds: readonly string[]) => PendingLarkStatusCard[]
  /** Restores a claimed status card after a retryable failure. */
  restoreStatusCard?: (card: PendingLarkStatusCard) => void
  now?: () => number
  retryBaseMs?: number
}

export class LarkReplyDrainer {
  private readonly deps: LarkReplyDrainerDeps
  private readonly retryBaseMs: number
  private readonly now: () => number
  private readonly running = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly retryAttempts = new Map<string, number>()
  private readonly drainTokens = new Map<string, object>()
  /** Bounded in-memory progress kept until `journal.sent` commits so retries never duplicate cards. */
  private readonly deliveryProgress = new Map<string, LarkReplyDeliveryProgress>()

  constructor(deps: LarkReplyDrainerDeps) {
    this.deps = deps
    this.retryBaseMs = deps.retryBaseMs ?? OUTBOX_RETRY_BASE_MS
    this.now = deps.now ?? Date.now
  }

  stop(): void {
    this.drainTokens.clear()
    this.again.clear()
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer)
    }
    this.retryTimers.clear()
    this.retryAttempts.clear()
    this.deliveryProgress.clear()
  }

  clearApp(appId: string): void {
    this.drainTokens.delete(appId)
    this.again.delete(appId)
    const timer = this.retryTimers.get(appId)
    if (timer) {
      clearTimeout(timer)
      this.retryTimers.delete(appId)
    }
    this.retryAttempts.delete(appId)
    const prefix = `${appId}\0`
    for (const key of this.deliveryProgress.keys()) {
      if (key.startsWith(prefix)) {
        this.deliveryProgress.delete(key)
      }
    }
  }

  hasPendingOutbox(): boolean {
    return this.running.size > 0 || this.again.size > 0 || this.retryTimers.size > 0
  }

  deliveryProgressCount(): number {
    return this.deliveryProgress.size
  }

  async drain(onlyAppId?: string): Promise<void> {
    const journal = this.deps.replyJournal?.() ?? null
    if (!journal) {
      return
    }
    const appIds = onlyAppId ? [onlyAppId] : this.deps.listConnectedAppIds()
    await Promise.all(appIds.map((appId) => this.drainAppSingleFlight(journal, appId)))
  }

  private drainAppSingleFlight(journal: ConnectorReplyJournal, appId: string): Promise<void> {
    const existing = this.running.get(appId)
    if (existing) {
      this.again.add(appId)
      return existing
    }
    const run = (async () => {
      do {
        this.again.delete(appId)
        await this.drainApp(journal, appId)
      } while (this.again.has(appId))
    })().finally(() => {
      this.running.delete(appId)
    })
    this.running.set(appId, run)
    return run
  }

  private async drainApp(journal: ConnectorReplyJournal, appId: string): Promise<void> {
    const client = this.deps.getClient(appId)
    if (!client) {
      return
    }
    const account = larkReplyAccount(appId)
    const token = this.drainTokens.get(appId) ?? {}
    this.drainTokens.set(appId, token)
    const isStillActive = () => this.drainTokens.get(appId) === token
    // Page with a cursor so rows that keep failing don't hide the rows behind them.
    let after: string | null = null
    let hadFailure = false
    for (;;) {
      let page: JournalConnectorReplyRow[]
      try {
        page = await journal.readOwed(account, after, OUTBOX_PAGE_SIZE)
      } catch (error) {
        console.warn('[lark-bridge] could not read reply outbox', error)
        if (isStillActive()) {
          this.scheduleRetry(appId)
        }
        return
      }
      after = page.at(-1)?.deliveryId ?? after
      const groups = new Map<string, FilledLarkReplyRow[]>()
      for (const row of page) {
        if (row.conversation.source !== 'lark' || !row.fill) {
          continue
        }
        const key = `${row.conversation.externalId}\0${row.fill.answerDeliveryId}`
        groups.set(key, [...(groups.get(key) ?? []), { ...row, fill: row.fill }])
      }
      for (const group of groups.values()) {
        if (!isStillActive()) {
          break
        }
        const head = group[0]!
        const ids = group.map(({ deliveryId }) => deliveryId)
        const progressKey = `${appId}\0${head.conversation.externalId}\0${head.fill.answerDeliveryId}`
        try {
          const delivered = await deliverLarkReplyGroup({
            client,
            appId,
            row: head,
            deliveryIds: ids,
            target: this.resolveTarget(appId, head.conversation.externalId),
            fallbackBotName: this.deps.getBotNameForApp(appId),
            replyInThreadDisabled: this.deps.replyInThreadDisabled,
            statusCards: this.deps.claimStatusCards(head.conversation.externalId, ids),
            progress: this.deliveryProgress.get(progressKey),
            setProgress: (next) => this.rememberDeliveryProgress(progressKey, next),
            restoreStatusCard: this.deps.restoreStatusCard,
            isStillActive,
            now: this.now
          })
          if (delivered && isStillActive()) {
            await journal.sent(ids.map((deliveryId) => ({ account, deliveryId })))
            this.deliveryProgress.delete(progressKey)
          }
        } catch (error) {
          hadFailure = true
          console.warn('[lark-bridge] reply delivery failed; will retry', { appId, error })
        }
      }
      if (!isStillActive()) {
        return
      }
      if (page.length < OUTBOX_PAGE_SIZE) {
        break
      }
    }
    if (hadFailure) {
      this.scheduleRetry(appId)
      return
    }
    this.retryAttempts.delete(appId)
  }

  private rememberDeliveryProgress(key: string, next: LarkReplyDeliveryProgress): void {
    const merged: LarkReplyDeliveryProgress = { ...this.deliveryProgress.get(key), ...next }
    this.deliveryProgress.delete(key)
    while (this.deliveryProgress.size >= MAX_DELIVERY_PROGRESS_ENTRIES) {
      const oldest = this.deliveryProgress.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.deliveryProgress.delete(oldest)
    }
    this.deliveryProgress.set(key, merged)
  }

  private resolveTarget(appId: string, externalId: string): LarkDeliveryTarget | null {
    const parsed = parseLarkConversationExternalId(externalId)
    if (!parsed || parsed.appId !== appId) {
      return null
    }
    const botName = this.deps.getBotNameForApp(appId)
    const thread = this.deps.stateStore.findThread(appId, { threadId: parsed.containerId })
    return thread
      ? {
          appId,
          botName,
          chatId: thread.chatId,
          replyToMessageId: thread.replyMessageId ?? thread.rootMessageId,
          isGroup: true
        }
      : { appId, botName, chatId: parsed.containerId, isGroup: false }
  }

  private scheduleRetry(appId: string): void {
    if (this.retryTimers.has(appId)) {
      return
    }
    const attempt = this.retryAttempts.get(appId) ?? 0
    this.retryAttempts.set(appId, attempt + 1)
    const delayMs = Math.min(OUTBOX_RETRY_MAX_MS, this.retryBaseMs * 2 ** attempt)
    const timer = setTimeout(() => {
      this.retryTimers.delete(appId)
      void this.drain(appId)
    }, delayMs)
    timer.unref?.()
    this.retryTimers.set(appId, timer)
  }
}
