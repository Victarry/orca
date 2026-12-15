// Turn-slot lifecycle, in-place failure card patching, and seam dispatch settlement for LarkBridge.
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  deliverLarkMessage,
  DISPATCH_FAILED_TEXT,
  isPermanentLarkClientError,
  notifyLarkDispatchFailed,
  type ActiveLarkTurnUi
} from './lark-bridge-delivery'
import { sendRoutedMessageToLarkSeam } from './lark-bridge-seam-events'
import { buildStatusCard, buildTerminalStatusCard } from './lark-cards'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router'
import { retryTransientLarkPatch } from './lark-patch-retry'
import { patchTurnStatusCard } from './lark-status-card-handoff'

export function enqueueTurnSlot(
  turns: Map<string, ActiveLarkTurnUi[]>,
  externalId: string,
  turn: ActiveLarkTurnUi
): void {
  const queue = turns.get(externalId) ?? []
  queue.push(turn)
  turns.set(externalId, queue)
}

/**
 * Releases a turn slot on merge (`inTurn`) or dispatch failure/refusal without calling
 * `deleteMessage`. Returns `true` when failure handling is complete (patched in place,
 * uncertain timeout where duplicate text must be suppressed, or aborted after unbind) and
 * `false` only when the caller should fall back to sending a new text error reply.
 */
export async function releaseTurnSlot(
  turns: Map<string, ActiveLarkTurnUi[]>,
  client: LarkRestClient,
  externalId: string,
  turn: ActiveLarkTurnUi,
  mergeIntoRunning: boolean,
  options: { isStillActive?: () => boolean; now?: number; patchRetryBaseMs?: number } = {}
): Promise<boolean> {
  const stillActive = () => !options.isStillActive || options.isStillActive()
  const queue = turns.get(externalId)
  const idx = queue ? queue.indexOf(turn) : -1
  if (queue && idx !== -1) {
    queue.splice(idx, 1)
  }
  const running = mergeIntoRunning ? queue?.at(-1) : undefined
  if (running) {
    running.deliveryIds.push(...turn.deliveryIds)
    if (turn.statusMessageId && !running.statusMessageId && !running.finalized) {
      running.statusMessageId = turn.statusMessageId
      running.lastPatchedAt = turn.lastPatchedAt
    } else if (running.statusMessageId && !running.finalized && stillActive()) {
      void patchTurnStatusCard(
        client,
        running,
        externalId,
        'Thinking…',
        options.now ?? Date.now(),
        options.isStillActive
      )
    }
    return false
  }
  if (queue && queue.length === 0) {
    turns.delete(externalId)
  }
  turn.finalized = true
  const cardId = turn.statusMessageId
  turn.statusMessageId = undefined
  if (!stillActive()) {
    return true
  }
  if (!cardId) {
    return false
  }
  await turn.inFlightPatch?.catch(() => undefined)
  if (!stillActive()) {
    return true
  }
  const card = buildTerminalStatusCard({
    statusText: DISPATCH_FAILED_TEXT,
    footerText: turn.botName
  })
  try {
    await retryTransientLarkPatch(() => client.patchCardMessage(cardId, card), {
      retryBaseMs: options.patchRetryBaseMs,
      isStillActive: options.isStillActive
    })
    return true
  } catch (error) {
    if (!stillActive()) {
      return true
    }
    if (!isPermanentLarkClientError(error)) {
      console.warn('[lark-bridge] error status card patch uncertain; suppressing duplicate reply', {
        appId: turn.appId,
        statusMessageId: cardId,
        error
      })
      return true
    }
    console.warn('[lark-bridge] error status card permanently unpatchable; falling back to reply', {
      appId: turn.appId,
      statusMessageId: cardId,
      error
    })
    return false
  }
}

async function postThinkingCard(
  client: LarkRestClient,
  turn: ActiveLarkTurnUi,
  externalId: string,
  replyInThreadDisabled: Set<string>
): Promise<string | undefined> {
  const card = buildStatusCard({
    statusText: 'Thinking…',
    botName: turn.botName,
    canStop: true,
    stopValue: { action: 'stop', externalId }
  })
  return (
    await deliverLarkMessage(client, turn, 'interactive', card, {
      replyInThreadDisabled
    }).catch(() => null)
  )?.messageId
}

/**
 * Posts (or defers while a prior turn holds an active card) the Thinking status card, enqueues
 * the turn slot, dispatches to the seam, and settles refused / merged / queued turn states.
 */
export async function dispatchTurnToLarkSeam(input: {
  seam: ExternalConversationSeam
  host: ExternalConversationHost
  client: LarkRestClient
  routed: LarkRoutedMessage
  externalId: string
  inboundText: string
  extraContext: readonly ConnectorContextItem[]
  signal: AbortSignal
  turns: Map<string, ActiveLarkTurnUi[]>
  turn: ActiveLarkTurnUi
  replyInThreadDisabled: Set<string>
  isStillActive: () => boolean
  now: () => number
  patchRetryBaseMs?: number
  failureState: { notified: boolean }
  fulfillPendingCreation?: (turn: ActiveLarkTurnUi, statusMessageId: string) => boolean
  onAccepted?: () => void
}): Promise<void> {
  const {
    seam,
    host,
    client,
    routed,
    externalId,
    inboundText,
    extraContext,
    signal,
    turns,
    turn,
    replyInThreadDisabled,
    isStillActive,
    now,
    patchRetryBaseMs,
    failureState,
    fulfillPendingCreation,
    onAccepted
  } = input
  const hasActiveStatusCard = (turns.get(externalId) ?? []).some(
    (t) => Boolean(t.statusMessageId || t.pendingCardPromise) && !t.finalized
  )
  if (!turn.statusMessageId && !hasActiveStatusCard) {
    turn.statusMessageId = await postThinkingCard(client, turn, externalId, replyInThreadDisabled)
  }
  if (!isStillActive()) {
    return
  }
  enqueueTurnSlot(turns, externalId, turn)

  let delivery
  try {
    delivery = await sendRoutedMessageToLarkSeam({
      seam,
      host,
      routed,
      externalId,
      inboundText,
      extraContext,
      signal,
      beforeCommit: isStillActive
    })
  } catch (error) {
    if (
      await releaseTurnSlot(turns, client, externalId, turn, false, {
        isStillActive,
        patchRetryBaseMs
      })
    ) {
      failureState.notified = true
    }
    throw error
  }
  if (delivery.outcome === 'accepted') {
    onAccepted?.()
  }
  if (delivery.outcome !== 'accepted') {
    const handled = await releaseTurnSlot(turns, client, externalId, turn, false, {
      isStillActive,
      patchRetryBaseMs
    })
    if (!handled && isStillActive()) {
      void notifyLarkDispatchFailed(client, routed.event.messageId)
    }
    return
  }
  if (delivery.inTurn) {
    await releaseTurnSlot(turns, client, externalId, turn, true, { isStillActive, now: now() })
    return
  }
  if (!turn.statusMessageId && !turn.finalized && !turn.consumedByDrainer && isStillActive()) {
    const creating = postThinkingCard(client, turn, externalId, replyInThreadDisabled)
    turn.pendingCardPromise = creating
    const createdId = await creating
    if (turn.pendingCardPromise === creating) {
      turn.pendingCardPromise = undefined
    }
    if (!createdId) {
      return
    }
    if (!turn.finalized && !turn.consumedByDrainer && isStillActive()) {
      turn.statusMessageId = createdId
      return
    }
    if (!turn.consumedByDrainer && fulfillPendingCreation?.(turn, createdId)) {
      return
    }
    if (isStillActive()) {
      const doneCard = buildTerminalStatusCard({ statusText: 'Done.', footerText: turn.botName })
      void retryTransientLarkPatch(() => client.patchCardMessage(createdId, doneCard), {
        retryBaseMs: patchRetryBaseMs,
        isStillActive
      }).catch(() => undefined)
    }
  }
}
