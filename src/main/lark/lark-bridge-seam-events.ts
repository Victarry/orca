// Seam event handling, prompt resolution, and lifecycle-guarded direct delivery for LarkBridge.
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  buildConnectorAsker,
  deliverLarkAnswer,
  postLarkPromptCard,
  type ActiveLarkTurnUi
} from './lark-bridge-delivery'
import { buildResolvedPromptCard, buildStatusCard } from './lark-cards'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
import { larkReplyAccount } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingPrompt, LarkRoutedMessage, LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'

export type LarkBridgeSeamContext = {
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  /** Verifies that `appId` is still bound at `expectedGeneration` before any outbound call. */
  getClientForTurn?: (appId: string, expectedGeneration?: number) => LarkRestClient | null
  getRouter: () => LarkRouter
  turns: Map<string, ActiveLarkTurnUi[]>
  replyInThreadDisabled: Set<string>
  now: () => number
  patchThrottleMs: number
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
    const cardTurn = queue.at(-1)
    const now = ctx.now()
    if (!cardTurn?.statusMessageId || now - cardTurn.lastPatchedAt < ctx.patchThrottleMs) {
      return
    }
    const client = resolveTurnClient(ctx, cardTurn.appId, cardTurn.appGeneration)
    if (!client) {
      return
    }
    cardTurn.lastPatchedAt = now
    const card = buildStatusCard({
      statusText: event.text ?? 'Working…',
      botName: cardTurn.botName,
      canStop: true,
      stopValue: { action: 'stop', externalId }
    })
    await client.patchCardMessage(cardTurn.statusMessageId, card).catch(() => undefined)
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
    if (queue.length === 0) {
      ctx.turns.delete(externalId)
    }
    const preDeleteClient = resolveTurnClient(ctx, ended.appId, ended.appGeneration)
    if (!preDeleteClient) {
      return
    }
    if (ended.statusMessageId) {
      await preDeleteClient.deleteMessage(ended.statusMessageId).catch(() => undefined)
      ended.statusMessageId = undefined
    }
    // Re-verify live app instance & generation AFTER awaiting deleteMessage before delivering body.
    const replyClient = resolveTurnClient(ctx, ended.appId, ended.appGeneration)
    if (!replyClient) {
      return
    }
    const markdown = !event.stateOnly ? event.lastAssistantMessage?.trim() : undefined
    if (markdown) {
      const tookSec = Math.max(1, Math.round((ctx.now() - ended.startedAt) / 1_000))
      await deliverLarkAnswer(replyClient, ended, markdown, `${ended.botName} · Took ${tookSec}s`, {
        replyInThreadDisabled: ctx.replyInThreadDisabled
      }).catch((error: unknown) =>
        console.warn('[lark-bridge] direct turn-end delivery failed', error)
      )
    }
  }
}
