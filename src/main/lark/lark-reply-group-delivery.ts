// Per-group outbox delivery helpers for LarkReplyDrainer: multi-card finalization, retryable errors, and progress.
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { outcomeSentence } from '../connector-cloud/connector-reply-outcome-sentence'
import {
  deliverLarkAnswer,
  isPermanentLarkClientError,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { buildTerminalStatusCard } from './lark-cards'
import type { LarkRestClient } from './lark-rest-client'
import type { PendingLarkStatusCard } from './lark-status-card-handoff'

export type FilledLarkReplyRow = JournalConnectorReplyRow & {
  fill: NonNullable<JournalConnectorReplyRow['fill']>
}

export type LarkReplyDeliveryProgress = {
  /** Primary answer card (or >24KB summaryCard) already delivered via PATCH or POST. */
  cardDelivered?: boolean
  /** Full answer body (card + >24KB reply.md file if applicable) already delivered. */
  bodyDelivered?: boolean
}

async function patchTerminalCards(input: {
  client: LarkRestClient
  appId: string
  cards: readonly PendingLarkStatusCard[]
  statusText: string
  fallbackBotName: string
  tookMs?: number
  now: () => number
  isStillActive: () => boolean
  restoreStatusCard?: (card: PendingLarkStatusCard) => void
}): Promise<boolean> {
  const {
    client,
    appId,
    cards,
    statusText,
    fallbackBotName,
    tookMs,
    now,
    isStillActive,
    restoreStatusCard
  } = input
  const remaining: PendingLarkStatusCard[] = []
  let retryableError: unknown = null
  for (let i = 0; i < cards.length; i += 1) {
    const card = cards[i]!
    await card.inFlightPatch?.catch(() => undefined)
    if (!isStillActive()) {
      return false
    }
    const botName = card.botName || fallbackBotName
    const elapsedMs = tookMs ?? (card.startedAt > 0 ? now() - card.startedAt : undefined)
    const footerText =
      elapsedMs !== undefined
        ? `${botName} · Took ${Math.max(1, Math.round(elapsedMs / 1_000))}s`
        : botName
    try {
      await client.patchCardMessage(
        card.statusMessageId,
        buildTerminalStatusCard({ statusText, footerText })
      )
    } catch (error) {
      if (!isStillActive()) {
        return false
      }
      if (isPermanentLarkClientError(error)) {
        console.warn('[lark-bridge] terminal status card permanently unpatchable; skipping', {
          appId,
          statusMessageId: card.statusMessageId,
          error
        })
        continue
      }
      remaining.push(card)
      retryableError ??= error
    }
  }
  if (retryableError) {
    if (isStillActive()) {
      for (const card of remaining) {
        restoreStatusCard?.(card)
      }
    }
    throw retryableError
  }
  return true
}

/**
 * Delivers one grouped outbox answer, patching primary & secondary status cards in place,
 * keeping retryable failures recoverable without duplicate POSTs, and aborting cleanly on unbind.
 */
export async function deliverLarkReplyGroup(input: {
  client: LarkRestClient
  appId: string
  row: FilledLarkReplyRow
  deliveryIds: readonly string[]
  target: LarkDeliveryTarget | null
  fallbackBotName: string
  replyInThreadDisabled: Set<string>
  statusCards: readonly PendingLarkStatusCard[]
  progress: LarkReplyDeliveryProgress | undefined
  setProgress: (next: LarkReplyDeliveryProgress) => void
  restoreStatusCard?: (card: PendingLarkStatusCard) => void
  isStillActive: () => boolean
  now: () => number
}): Promise<boolean> {
  const {
    client,
    appId,
    row,
    target,
    fallbackBotName,
    replyInThreadDisabled,
    statusCards,
    progress,
    setProgress,
    restoreStatusCard,
    isStillActive,
    now
  } = input
  const { outcome, prose, answerDeliveryId, tookMs, toolsRan } = row.fill
  if (!isStillActive()) {
    return false
  }
  if (outcome === 'quiet' || outcome === 'unattributed' || outcome === 'stop_covered') {
    return patchTerminalCards({
      client,
      appId,
      cards: statusCards,
      statusText: outcome === 'stop_covered' ? 'Stopped.' : 'Done.',
      fallbackBotName,
      tookMs,
      now,
      isStillActive,
      restoreStatusCard
    })
  }
  if (!target) {
    return true
  }
  const markdown =
    outcome === 'answered' && prose ? prose : outcomeSentence(outcome, 'Orca', toolsRan)
  const footerText =
    outcome === 'answered' && tookMs !== undefined
      ? `${target.botName} · Took ${Math.max(1, Math.round(tookMs / 1_000))}s`
      : target.botName

  let cardDelivered = Boolean(progress?.cardDelivered)
  const bodyAlreadyDelivered = Boolean(progress?.bodyDelivered)
  const primaryCard = cardDelivered ? undefined : statusCards[0]
  const secondaryCards = cardDelivered ? statusCards : statusCards.slice(1)

  if (!bodyAlreadyDelivered) {
    let patchFailedPermanently = false
    try {
      const completed = await deliverLarkAnswer(client, target, markdown, footerText, {
        replyInThreadDisabled,
        uuid: answerDeliveryId,
        statusMessageId: cardDelivered ? undefined : primaryCard?.statusMessageId,
        inFlightPatch: primaryCard?.inFlightPatch,
        summaryCardDelivered: cardDelivered,
        onSummaryCardDelivered: () => {
          cardDelivered = true
          if (isStillActive()) {
            setProgress({ cardDelivered: true })
          }
        },
        onPermanentPatchFailure: () => {
          patchFailedPermanently = true
        },
        isStillActive
      })
      if (!completed) {
        return false
      }
      cardDelivered = true
      if (isStillActive()) {
        setProgress({ cardDelivered: true, bodyDelivered: true })
      }
    } catch (error) {
      if (isStillActive()) {
        if (primaryCard && !cardDelivered && !patchFailedPermanently) {
          restoreStatusCard?.(primaryCard)
        }
        for (const card of secondaryCards) {
          restoreStatusCard?.(card)
        }
      }
      throw error
    }
  }

  if (secondaryCards.length === 0) {
    return true
  }
  return patchTerminalCards({
    client,
    appId,
    cards: secondaryCards,
    statusText: 'Answered above.',
    fallbackBotName: target.botName,
    now,
    isStillActive,
    restoreStatusCard
  })
}
