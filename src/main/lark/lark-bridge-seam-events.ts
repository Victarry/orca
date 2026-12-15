// Seam event handling, prompt resolution, and lifecycle-guarded direct delivery for LarkBridge.
import type {
  ConnectorContextItem,
  ConnectorPrompt
} from '../../shared/connectors/connector-cloud-contract'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  buildConnectorAsker,
  deliverLarkAnswer,
  deliverLarkMessage,
  type ActiveLarkTurnUi
} from './lark-bridge-delivery'
import { buildPromptCard, buildResolvedPromptCard, buildTerminalStatusCard } from './lark-cards'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
import { larkReplyAccount } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingPrompt, LarkRoutedMessage, LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'
import { retryTransientLarkPatch } from './lark-patch-retry'
import { patchTurnStatusCard } from './lark-status-card-handoff'

const DIRECT_QUIET_MARKER_RE = /^[`*_]*NO_REPLY[`*_.!]*$/

export type LarkBridgeSeamContext = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  /** Verifies that `appId` is still bound at `expectedGeneration` before any outbound call. */
  getClientForTurn?: (appId: string, expectedGeneration?: number) => LarkRestClient | null
  getRouter: () => LarkRouter
  turns: Map<string, ActiveLarkTurnUi[]>
  /** Hands off an ended `stateOnly` turn's status card to the outbox drainer for in-place PATCH. */
  handoffStatusCard?: (externalId: string, turn: ActiveLarkTurnUi) => void
  replyInThreadDisabled: Set<string>
  now: () => number
  patchThrottleMs: number
  patchRetryBaseMs?: number
}

function resolveTurnClient(
  ctx: Pick<LarkBridgeSeamContext, 'getClient' | 'getClientForTurn'>,
  appId: string,
  expectedGeneration?: number
): LarkRestClient | null {
  return ctx.getClientForTurn
    ? ctx.getClientForTurn(appId, expectedGeneration)
    : ctx.getClient(appId)
}

async function postLarkPromptCard(
  client: LarkRestClient,
  turn: ActiveLarkTurnUi,
  externalId: string,
  prompt: ConnectorPrompt,
  replyInThreadDisabled: Set<string>
): Promise<LarkPendingPrompt | null> {
  if (prompt.kind === 'unsupported') {
    return null
  }
  const title =
    prompt.kind === 'approval' ? `Approve ${prompt.tool}` : (prompt.header ?? 'Question')
  const body = prompt.kind === 'approval' ? (prompt.summary ?? '') : prompt.question
  const card = buildPromptCard({
    promptId: prompt.promptId,
    kind: prompt.kind,
    title,
    body,
    options: prompt.options.map((opt) => ({
      id: opt.id,
      label: opt.label,
      style:
        opt.id === 'allow' || opt.id === 'approve' ? ('primary' as const) : ('default' as const)
    })),
    footerText: turn.botName
  })
  const sent = await deliverLarkMessage(client, turn, 'interactive', card, {
    replyInThreadDisabled
  }).catch(() => null)
  return sent?.messageId
    ? {
        appId: turn.appId,
        externalId,
        promptId: prompt.promptId,
        kind: prompt.kind,
        title,
        openMessageId: sent.messageId,
        ownerOnly: prompt.kind === 'approval' || prompt.raisedBy === 'orca'
      }
    : null
}

export async function answerLarkBridgePrompt(
  ctx: Pick<LarkBridgeSeamContext, 'seam' | 'host' | 'getClient'>,
  prompt: LarkPendingPrompt,
  optionId: string,
  actorOpenId: string
): Promise<boolean> {
  const seam = ctx.seam()
  const delivery = seam
    ? await seam.answer(
        ctx.host(),
        { source: 'lark', externalId: prompt.externalId },
        prompt.promptId,
        optionId
      )
    : null
  if (delivery?.outcome !== 'accepted') {
    return false
  }
  const resolved = buildResolvedPromptCard({
    title: prompt.title,
    resolutionText: `Answered by ${actorOpenId}: **${optionId}**`
  })
  void ctx
    .getClient(prompt.appId)
    ?.patchCardMessage(prompt.openMessageId, resolved)
    .catch(() => undefined)
  return true
}

export async function cancelLarkBridgeConversation(
  ctx: Pick<LarkBridgeSeamContext, 'seam' | 'host' | 'stateStore' | 'now'>,
  appId: string,
  externalId: string
): Promise<boolean> {
  const seam = ctx.seam()
  const parsed = parseLarkConversationExternalId(externalId)
  if (!seam || !parsed || parsed.appId !== appId) {
    return false
  }
  const thread = ctx.stateStore.findThread(appId, { rootMessageId: parsed.containerId })
  const canonicalExternalId = thread
    ? larkConversationExternalId(appId, thread.threadId)
    : externalId
  const delivery = await seam.cancel(
    ctx.host(),
    { source: 'lark', externalId: canonicalExternalId },
    `stop_${appId}_${ctx.now()}`
  )
  return delivery.outcome === 'accepted'
}

export function sendRoutedMessageToLarkSeam(input: {
  seam: ExternalConversationSeam
  host: ExternalConversationHost
  routed: LarkRoutedMessage
  externalId: string
  inboundText: string
  extraContext?: readonly ConnectorContextItem[]
  signal?: AbortSignal
  beforeCommit?: () => boolean
}): Promise<{ outcome: string; inTurn?: boolean }> {
  const { seam, host, routed, externalId, inboundText, extraContext, signal, beforeCommit } = input
  const asker = buildConnectorAsker(routed, inboundText, extraContext)
  const reply = { account: larkReplyAccount(routed.app.appId) }
  const key = { source: 'lark' as const, externalId }
  const guards = {
    ...(signal ? { signal } : {}),
    ...(beforeCommit ? { beforeCommit } : {})
  }
  return seam.linkedChat(key, routed.bot.id)
    ? seam.send(host, key, routed.event.messageId, { text: inboundText, asker, reply, ...guards })
    : seam
        .start(host, key, routed.event.messageId, {
          agent: routed.bot.agent,
          target: { kind: routed.isGroup ? 'bot' : 'bot-chat', botId: routed.bot.id },
          prompt: inboundText,
          asker,
          reply,
          ...guards
        })
        .then((s) => s.initial)
}

export async function handleLarkBridgeSeamEvent(
  ctx: LarkBridgeSeamContext,
  event: ConversationSnapshot | ConversationEvent
): Promise<void> {
  if (event.kind === 'snapshot' || event.conversation.source !== 'lark') {
    return
  }
  const { externalId } = event.conversation
  const parsed = parseLarkConversationExternalId(externalId)
  const queue = ctx.turns.get(externalId)
  const turn = queue?.[0]
  if (!parsed || !queue || !turn) {
    return
  }
  if (event.kind === 'activity') {
    const cardTurn = queue[0]
    const now = ctx.now()
    if (
      !cardTurn ||
      cardTurn.finalized ||
      !cardTurn.statusMessageId ||
      now - cardTurn.lastPatchedAt < ctx.patchThrottleMs
    ) {
      return
    }
    const client = resolveTurnClient(ctx, cardTurn.appId, cardTurn.appGeneration)
    if (!client) {
      return
    }
    await patchTurnStatusCard(
      client,
      cardTurn,
      externalId,
      event.text ?? 'Working…',
      now,
      () => resolveTurnClient(ctx, cardTurn.appId, cardTurn.appGeneration) !== null
    )
    return
  }
  if (event.kind === 'prompt' && !event.answered) {
    const client = resolveTurnClient(ctx, turn.appId, turn.appGeneration)
    if (!client) {
      return
    }
    const registered = await postLarkPromptCard(
      client,
      turn,
      externalId,
      event.prompt,
      ctx.replyInThreadDisabled
    )
    if (registered && resolveTurnClient(ctx, turn.appId, turn.appGeneration)) {
      ctx.getRouter().registerPendingPrompt(registered)
    }
    return
  }
  if (event.kind === 'turn-ended') {
    const ended = queue.shift()!
    ended.finalized = true
    if (queue.length === 0) {
      ctx.turns.delete(externalId)
    }
    if (event.stateOnly) {
      if (ended.statusMessageId || ended.pendingCardPromise) {
        ctx.handoffStatusCard?.(externalId, ended)
      }
      return
    }
    const replyClient = resolveTurnClient(ctx, ended.appId, ended.appGeneration)
    if (!replyClient) {
      return
    }
    const statusMessageId = ended.statusMessageId
    ended.statusMessageId = undefined
    const raw = event.lastAssistantMessage?.trim()
    const markdown = raw && !DIRECT_QUIET_MARKER_RE.test(raw) ? raw : undefined
    const tookSec = Math.max(1, Math.round((ctx.now() - ended.startedAt) / 1_000))
    const footerText = `${ended.botName} · Took ${tookSec}s`
    const isStillActive = () => resolveTurnClient(ctx, ended.appId, ended.appGeneration) !== null
    if (markdown) {
      let summaryCardDelivered = false
      let patchFailedPermanently = false
      await retryTransientLarkPatch(
        () =>
          deliverLarkAnswer(replyClient, ended, markdown, footerText, {
            replyInThreadDisabled: ctx.replyInThreadDisabled,
            statusMessageId:
              summaryCardDelivered || patchFailedPermanently ? undefined : statusMessageId,
            inFlightPatch: ended.inFlightPatch,
            summaryCardDelivered,
            onSummaryCardDelivered: () => {
              summaryCardDelivered = true
            },
            onPermanentPatchFailure: () => {
              patchFailedPermanently = true
            },
            isStillActive
          }),
        { retryBaseMs: ctx.patchRetryBaseMs, isStillActive }
      ).catch((error: unknown) =>
        console.warn('[lark-bridge] direct turn-end delivery failed', error)
      )
      return
    }
    if (statusMessageId) {
      await ended.inFlightPatch?.catch(() => undefined)
      const patchClient = resolveTurnClient(ctx, ended.appId, ended.appGeneration)
      if (!patchClient) {
        return
      }
      const statusText =
        event.stopReason === 'cancellation' ||
        event.stopReason === 'interruption' ||
        event.stopReason === 'superseded'
          ? 'Stopped.'
          : event.stopReason === 'failure'
            ? 'Stopped before answering. Send again to retry.'
            : 'Done.'
      const terminalCard = buildTerminalStatusCard({ statusText, footerText })
      await retryTransientLarkPatch(
        () => patchClient.patchCardMessage(statusMessageId, terminalCard),
        { retryBaseMs: ctx.patchRetryBaseMs, isStillActive }
      ).catch((error: unknown) =>
        console.warn('[lark-bridge] direct terminal status card patch failed', error)
      )
    }
  }
}
