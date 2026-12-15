// Bounded TTL handoff store and serialized in-place PATCH helpers for Lark turn status cards.
import type { ActiveLarkTurnUi } from './lark-bridge-delivery'
import { buildStatusCard } from './lark-cards'
import type { LarkRestClient } from './lark-rest-client'

const DEFAULT_HANDOFF_TTL_MS = 15 * 60 * 1_000
const DEFAULT_HANDOFF_MAX_ENTRIES = 500

export type PendingLarkStatusCard = {
  appId: string
  externalId: string
  statusMessageId: string
  botName: string
  startedAt: number
  /** Any in-flight progress/refresh PATCH on this card; final PATCH awaits it first. */
  inFlightPatch?: Promise<void>
  handedOffAt: number
  deliveryIds: string[]
}

export type LarkStatusCardHandoffOptions = {
  ttlMs?: number
  maxEntries?: number
  now?: () => number
}

type PendingCardCreation = {
  externalId: string
  turn: ActiveLarkTurnUi
  handedOffAt: number
}

const deliveryKey = (externalId: string, deliveryId: string): string =>
  `${externalId}\0${deliveryId}`

/**
 * Holds ended turns' `statusMessageId`s until `LarkReplyDrainer` atomically claims them for
 * in-place PATCH, bounded by TTL and capacity and cleared on app disconnect/teardown.
 */
export class LarkStatusCardHandoffStore {
  private readonly ttlMs: number
  private readonly maxEntries: number
  private readonly now: () => number
  /** Insertion-ordered by `statusMessageId` so oldest entries evict first. */
  private readonly byMessageId = new Map<string, PendingLarkStatusCard>()
  private readonly byDeliveryKey = new Map<string, PendingLarkStatusCard>()
  /** Tracks ended `stateOnly` turns whose deferred Thinking card POST is still in flight. */
  private readonly pendingCreations = new Map<ActiveLarkTurnUi, PendingCardCreation>()
  private readonly byPendingDeliveryKey = new Map<string, PendingCardCreation>()

  constructor(options: LarkStatusCardHandoffOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_HANDOFF_TTL_MS
    this.maxEntries = options.maxEntries ?? DEFAULT_HANDOFF_MAX_ENTRIES
    this.now = options.now ?? Date.now
  }

  register(input: Omit<PendingLarkStatusCard, 'handedOffAt'>): void {
    this.pruneExpired()
    if (!input.statusMessageId || input.deliveryIds.length === 0) {
      return
    }
    this.insert({ ...input, deliveryIds: [...input.deliveryIds], handedOffAt: this.now() })
  }

  registerPendingCreation(externalId: string, turn: ActiveLarkTurnUi): void {
    this.pruneExpired()
    if (turn.consumedByDrainer || turn.deliveryIds.length === 0) {
      return
    }
    const existing = this.pendingCreations.get(turn)
    if (existing) {
      this.deletePendingCreation(existing)
    }
    const entry: PendingCardCreation = { externalId, turn, handedOffAt: this.now() }
    this.pendingCreations.set(turn, entry)
    for (const id of turn.deliveryIds) {
      this.byPendingDeliveryKey.set(deliveryKey(externalId, id), entry)
    }
  }

  /**
   * Promotes a pending-creation handoff into a real status card if drainer has not consumed it yet.
   * Returns `true` when promoted; `false` when already consumed or cleared.
   */
  fulfillPendingCreation(turn: ActiveLarkTurnUi, statusMessageId: string): boolean {
    this.pruneExpired()
    const entry = this.pendingCreations.get(turn)
    if (!entry) {
      return false
    }
    this.deletePendingCreation(entry)
    if (turn.consumedByDrainer) {
      return false
    }
    this.register({
      appId: turn.appId,
      externalId: entry.externalId,
      statusMessageId,
      botName: turn.botName,
      startedAt: turn.startedAt,
      inFlightPatch: turn.inFlightPatch,
      deliveryIds: turn.deliveryIds
    })
    return true
  }

  /** Re-registers a claimed card after a retryable failure, refreshing its TTL window. */
  restore(card: PendingLarkStatusCard): void {
    this.pruneExpired()
    if (!card.statusMessageId || card.deliveryIds.length === 0) {
      return
    }
    this.insert({ ...card, deliveryIds: [...card.deliveryIds], handedOffAt: this.now() })
  }

  /** Atomically claims and removes ALL handed-off status cards matching any of `deliveryIds`. */
  claimAll(externalId: string, deliveryIds: readonly string[]): PendingLarkStatusCard[] {
    this.pruneExpired()
    const claimed: PendingLarkStatusCard[] = []
    for (const deliveryId of deliveryIds) {
      const key = deliveryKey(externalId, deliveryId)
      const hit = this.byDeliveryKey.get(key)
      if (hit) {
        this.deleteEntry(hit)
        claimed.push(hit)
      }
      const pending = this.byPendingDeliveryKey.get(key)
      if (pending) {
        pending.turn.consumedByDrainer = true
        this.deletePendingCreation(pending)
      }
    }
    return claimed
  }

  /** Atomically claims the first handed-off status card matching any of `deliveryIds`. */
  claim(externalId: string, deliveryIds: readonly string[]): PendingLarkStatusCard | null {
    return this.claimAll(externalId, deliveryIds)[0] ?? null
  }

  clearApp(appId: string): void {
    for (const entry of Array.from(this.byMessageId.values())) {
      if (entry.appId === appId) {
        this.deleteEntry(entry)
      }
    }
    for (const pending of Array.from(this.pendingCreations.values())) {
      if (pending.turn.appId === appId) {
        this.deletePendingCreation(pending)
      }
    }
  }

  clearAll(): void {
    this.byMessageId.clear()
    this.byDeliveryKey.clear()
    this.pendingCreations.clear()
    this.byPendingDeliveryKey.clear()
  }

  size(): number {
    this.pruneExpired()
    return this.byMessageId.size + this.pendingCreations.size
  }

  private insert(entry: PendingLarkStatusCard): void {
    const existingByMsg = this.byMessageId.get(entry.statusMessageId)
    if (existingByMsg) {
      this.deleteEntry(existingByMsg)
    }
    for (const id of entry.deliveryIds) {
      const existingByDel = this.byDeliveryKey.get(deliveryKey(entry.externalId, id))
      if (existingByDel) {
        this.deleteEntry(existingByDel)
      }
    }
    while (this.byMessageId.size >= this.maxEntries) {
      const oldest = this.byMessageId.values().next().value
      if (!oldest) {
        break
      }
      this.deleteEntry(oldest)
    }
    this.byMessageId.set(entry.statusMessageId, entry)
    for (const id of entry.deliveryIds) {
      this.byDeliveryKey.set(deliveryKey(entry.externalId, id), entry)
    }
  }

  private deleteEntry(entry: PendingLarkStatusCard): void {
    this.byMessageId.delete(entry.statusMessageId)
    for (const id of entry.deliveryIds) {
      const key = deliveryKey(entry.externalId, id)
      if (this.byDeliveryKey.get(key) === entry) {
        this.byDeliveryKey.delete(key)
      }
    }
  }

  private deletePendingCreation(entry: PendingCardCreation): void {
    this.pendingCreations.delete(entry.turn)
    for (const id of entry.turn.deliveryIds) {
      const key = deliveryKey(entry.externalId, id)
      if (this.byPendingDeliveryKey.get(key) === entry) {
        this.byPendingDeliveryKey.delete(key)
      }
    }
  }

  private pruneExpired(): void {
    const cutoff = this.now() - this.ttlMs
    for (const entry of Array.from(this.byMessageId.values())) {
      if (entry.handedOffAt < cutoff) {
        this.deleteEntry(entry)
      }
    }
    for (const pending of Array.from(this.pendingCreations.values())) {
      if (pending.handedOffAt < cutoff) {
        this.deletePendingCreation(pending)
      }
    }
  }
}

export function handoffLarkTurnStatusCard(
  handoffs: LarkStatusCardHandoffStore,
  externalId: string,
  ended: ActiveLarkTurnUi
): void {
  if (ended.consumedByDrainer) {
    ended.statusMessageId = undefined
    return
  }
  const statusMessageId = ended.statusMessageId
  ended.statusMessageId = undefined
  if (statusMessageId) {
    handoffs.register({
      appId: ended.appId,
      externalId,
      statusMessageId,
      botName: ended.botName,
      startedAt: ended.startedAt,
      inFlightPatch: ended.inFlightPatch,
      deliveryIds: ended.deliveryIds
    })
    return
  }
  if (ended.pendingCardPromise) {
    handoffs.registerPendingCreation(externalId, ended)
  }
}

/**
 * Atomically claims ALL status cards for `deliveryIds` across handed-off and active turns,
 * and marks matching active turns (including those still creating a deferred card) as consumed.
 */
export function claimLarkStatusCards(
  turns: Map<string, ActiveLarkTurnUi[]>,
  handoffs: LarkStatusCardHandoffStore,
  externalId: string,
  deliveryIds: readonly string[],
  now: () => number
): PendingLarkStatusCard[] {
  const claimed = handoffs.claimAll(externalId, deliveryIds)
  const seen = new Set(claimed.map((c) => c.statusMessageId))
  const answered = new Set(deliveryIds)
  for (const turn of turns.get(externalId) ?? []) {
    if (!turn.deliveryIds.some((id) => answered.has(id))) {
      continue
    }
    turn.finalized = true
    turn.consumedByDrainer = true
    const cardId = turn.statusMessageId
    turn.statusMessageId = undefined
    if (cardId && !seen.has(cardId)) {
      seen.add(cardId)
      claimed.push({
        appId: turn.appId,
        externalId,
        statusMessageId: cardId,
        botName: turn.botName,
        startedAt: turn.startedAt,
        inFlightPatch: turn.inFlightPatch,
        handedOffAt: now(),
        deliveryIds: [...turn.deliveryIds]
      })
    }
  }
  return claimed
}

/**
 * Serializes non-final status card PATCHes per turn and aborts immediately once the turn
 * enters terminal state or the app lifecycle is no longer active.
 */
export function patchTurnStatusCard(
  client: LarkRestClient,
  turn: ActiveLarkTurnUi,
  externalId: string,
  statusText: string,
  now: number,
  isStillActive?: () => boolean
): Promise<void> {
  if (turn.finalized || !turn.statusMessageId || (isStillActive && !isStillActive())) {
    return Promise.resolve()
  }
  const messageId = turn.statusMessageId
  turn.lastPatchedAt = now
  const card = buildStatusCard({
    statusText,
    botName: turn.botName,
    canStop: true,
    stopValue: { action: 'stop', externalId }
  })
  const prev = turn.inFlightPatch ?? Promise.resolve()
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      if (turn.finalized || turn.statusMessageId !== messageId) {
        return
      }
      if (isStillActive && !isStillActive()) {
        return
      }
      await client.patchCardMessage(messageId, card).catch(() => undefined)
    })
  turn.inFlightPatch = next
  void next.finally(() => {
    if (turn.inFlightPatch === next) {
      turn.inFlightPatch = undefined
    }
  })
  return next
}
