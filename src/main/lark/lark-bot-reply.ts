// Local Feishu/Lark delivery adapter for `orca bot reply` (--text, --file, --react) on Lark-woken turns.
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../bots/bot-look-around-policy'
import { botOfSession } from '../bots/bot-session-tabs'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcContext } from '../runtime/rpc/core'
import { ConnectorActError } from '../runtime/rpc/methods/connector-act-error'
import {
  LARK_LOCAL_REPLY_REQUIRED,
  resolveActiveLarkReplyContext,
  resolveFrozenLarkReplyContext,
  resolveLarkHostForReply,
  throwIfLocalLarkReplyRequired,
  type ActiveLarkReplyContext,
  type ResolveLarkReplyDeps
} from './lark-bot-reply-context'
import { verifyMatchedSessionCaller } from './lark-cli-caller'
import { deliverLarkPayload, type LarkOutboundFileBytes } from './lark-proactive-delivery'
import {
  extractLarkExternalIdFromOpener,
  normalizeLarkEmoji,
  parseLarkMessageRef,
  resolveLarkAppAndClient
} from './lark-proactive-target'
import { clearLarkReplyTicketsForTests, retireLarkReplyTicket } from './lark-reply-tickets'

export {
  clearLarkReplyTicketsForTests,
  extractLarkExternalIdFromOpener,
  LARK_LOCAL_REPLY_REQUIRED,
  resolveActiveLarkReplyContext,
  resolveFrozenLarkReplyContext,
  throwIfLocalLarkReplyRequired,
  type ActiveLarkReplyContext,
  type ResolveLarkReplyDeps
}

const MAX_REPLY_DEDUPE_ENTRIES = 500

export type LarkTurnReplyResult = {
  status: 'posted'
  place: string
  messageIds: string[]
  posts: number
}

const replyDedupe = new Map<string, Promise<LarkTurnReplyResult>>()

export function clearLarkReplyDedupeForTests(): void {
  replyDedupe.clear()
}

function lookAroundRefusal(
  runtime: Pick<OrcaRuntimeService, 'lookAround'>,
  sessionId: string | undefined
): string | null {
  if (!sessionId) {
    return null
  }
  return runtime.lookAround.botOfTidyUp(sessionId)
    ? REPLY_ONLY_REFUSAL
    : runtime.lookAround.botOfLook(sessionId)
      ? LOOK_AROUND_REFUSAL
      : null
}

export async function replyToLarkTurn(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'larkHost' | 'ensureLarkHost' | 'lookAround'>,
  context: ActiveLarkReplyContext,
  input: {
    replyId: string
    text?: string
    files?: readonly LarkOutboundFileBytes[]
    filePaths?: readonly string[]
    allowedFileRoots?: readonly string[]
    sessionId?: string
    ticketId?: string
  }
): Promise<LarkTurnReplyResult> {
  const refusal = lookAroundRefusal(runtime, input.sessionId)
  if (refusal) {
    throw new Error(refusal)
  }
  const dedupeKey = `${input.sessionId ?? context.botId}:${input.replyId}`
  const existing = replyDedupe.get(dedupeKey)
  if (existing) {
    return existing
  }
  const promise = (async (): Promise<LarkTurnReplyResult> => {
    const host = await resolveLarkHostForReply(runtime)
    if (!host) {
      throw new Error('connector_not_connected')
    }
    const bot = runtime.bots.list().find((entry) => entry.id === context.botId)
    if (!bot) {
      throw new Error('not_this_bots_conversation')
    }
    const { client } = await resolveLarkAppAndClient(host, bot, context.appId)
    const sent = await deliverLarkPayload({
      client,
      appId: context.appId,
      botName: context.botName,
      destination: context.destination,
      text: input.text,
      files: input.files,
      filePaths: input.filePaths,
      allowedFileRoots: input.allowedFileRoots,
      mode: 'card',
      replyId: input.replyId
    })
    if (input.ticketId) {
      retireLarkReplyTicket(input.ticketId)
    }
    return {
      status: 'posted',
      place: context.place,
      messageIds: sent.messageIds,
      posts: Math.max(1, sent.messageIds.length)
    }
  })().catch((error: unknown) => {
    replyDedupe.delete(dedupeKey)
    throw error
  })
  if (replyDedupe.size >= MAX_REPLY_DEDUPE_ENTRIES) {
    const oldest = replyDedupe.keys().next().value
    if (oldest !== undefined) {
      replyDedupe.delete(oldest)
    }
  }
  replyDedupe.set(dedupeKey, promise)
  return promise
}

export async function reactToLarkTurn(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'larkHost' | 'ensureLarkHost' | 'lookAround'>,
  context: Pick<RpcContext, 'orchestrationCaller' | 'pairedDeviceId' | 'callerScope'>,
  sessionId: string,
  ref: string,
  emoji: string
): Promise<{ ok: true }> {
  if (!verifyMatchedSessionCaller(context, sessionId)) {
    throw new ConnectorActError(
      'connector_refused',
      'Cannot react on a Feishu / Lark turn for an unverified or different session.'
    )
  }
  const bot = runtime.bots.enabled() ? botOfSession(runtime.bots, sessionId) : null
  if (!bot) {
    throw new ConnectorActError(
      'not_a_bot_session',
      "This isn't a bot's chat. Connector actions act as a bot: run them from a bot's chat or one of its automation runs."
    )
  }
  const refusal = lookAroundRefusal(runtime, sessionId)
  if (refusal) {
    throw new ConnectorActError('look_around_reads_only', refusal)
  }
  const parsed = parseLarkMessageRef(ref)
  if (!parsed) {
    throw new ConnectorActError('connector_invalid_request', `Invalid Feishu / Lark ref "${ref}".`)
  }
  const host = await resolveLarkHostForReply(runtime)
  if (!host) {
    throw new ConnectorActError('connector_not_connected', 'Feishu / Lark connector is not ready.')
  }
  try {
    const { client } = await resolveLarkAppAndClient(host, bot, parsed.appId)
    await client.addReaction(parsed.messageId, normalizeLarkEmoji(emoji))
    return { ok: true }
  } catch (error) {
    throw new ConnectorActError(
      'connector_refused',
      error instanceof Error ? error.message : 'Feishu / Lark reaction failed.'
    )
  }
}
