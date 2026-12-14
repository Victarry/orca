// Local Feishu/Lark adapter for `orca bot reply` (--text, --file, --react) on Lark-woken turns.
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../bots/bot-look-around-policy'
import { botOfSession } from '../bots/bot-session-tabs'
import type { ReplyTarget } from '../external-conversations/external-conversation-types'
import { chatPaneKey } from '../external-conversations/external-conversation-chat'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { ConnectorActError } from '../runtime/rpc/methods/connector-act-error'
import { readBotTurn } from '../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import type { LarkHostService } from './lark-host-service'
import { parseLarkConversationExternalId } from './lark-message-text'
import { deliverLarkPayload } from './lark-proactive-delivery'
import type { LarkSessionTurnReader } from './lark-proactive-guard'
import {
  buildLarkContainerDestination,
  extractLarkExternalIdFromOpener,
  normalizeLarkEmoji,
  parseLarkMessageRef,
  resolveLarkAppAndClient,
  type ResolvedLarkDestination
} from './lark-proactive-target'
import { larkConnectorOn } from './lark-switch'

export { extractLarkExternalIdFromOpener }

const MAX_REPLY_DEDUPE_ENTRIES = 500
export const LARK_LOCAL_REPLY_REQUIRED = 'lark_local_reply_required'

export type ActiveLarkReplyContext = {
  botId: string
  botName: string
  appId: string
  destination: ResolvedLarkDestination
  place: string
}

export type LarkTurnReplyResult = {
  status: 'posted'
  place: string
  messageIds: string[]
  posts: number
}

type PublishedWorkLookup = {
  publishedWork(
    sessionId: string
  ): { activeTurnOpener?: { body: AgentJournalItemBody } | null } | undefined
}

export type ResolveLarkReplyDeps = {
  structuredHost?: () => PublishedWorkLookup | null
  readTurn?: LarkSessionTurnReader
}

const replyDedupe = new Map<string, Promise<LarkTurnReplyResult>>()

export function clearLarkReplyDedupeForTests(): void {
  replyDedupe.clear()
}

async function resolveLarkHost(
  runtime: Pick<OrcaRuntimeService, 'larkHost' | 'ensureLarkHost'>
): Promise<LarkHostService | null> {
  if (!larkConnectorOn()) {
    return null
  }
  return (await runtime.ensureLarkHost?.().catch(() => null)) ?? runtime.larkHost ?? null
}

async function resolveContextForExternalId(
  host: Pick<LarkHostService, 'listAppStates' | 'stateStore'>,
  bot: { id: string; name: string },
  externalId: string,
  fallbackPlace?: string
): Promise<ActiveLarkReplyContext | null> {
  const parsed = parseLarkConversationExternalId(externalId)
  if (!parsed) {
    return null
  }
  const appStates = await host.listAppStates(bot.id)
  if (!appStates.some((entry) => entry.appId === parsed.appId)) {
    return null
  }
  const destination = buildLarkContainerDestination(
    host.stateStore,
    parsed.appId,
    parsed.containerId
  )
  return {
    botId: bot.id,
    botName: bot.name,
    appId: parsed.appId,
    destination,
    place: fallbackPlace || destination.label
  }
}

async function resolveHomeChatLarkExternalId(
  runtime: OrcaRuntimeService,
  sessionId: string,
  target: ReplyTarget | null,
  deps: ResolveLarkReplyDeps
): Promise<string | null> {
  const work = (deps.structuredHost ?? getStructuredAgentSessionHost)()?.publishedWork(sessionId)
  if (work !== undefined) {
    return work.activeTurnOpener
      ? extractLarkExternalIdFromOpener(work.activeTurnOpener.body)
      : null
  }
  if (!target || target.key.source !== 'lark' || target.turnId === null) {
    return null
  }
  try {
    const read = deps.readTurn
      ? await deps.readTurn(sessionId)
      : await readBotTurn(runtime, runtime.getOrchestrationDb(), sessionId)
    if (
      read.turn.typedByOwner ||
      read.turn.automationRun ||
      read.turn.readBack ||
      read.turn.wokenAt?.source !== 'lark'
    ) {
      return null
    }
    const parsedRef = read.turn.wokenAt.messageRef
      ? parseLarkMessageRef(read.turn.wokenAt.messageRef)
      : null
    return parsedRef ? `${parsedRef.appId}:${parsedRef.chatId}` : target.key.externalId
  } catch {
    return null
  }
}

export async function resolveActiveLarkReplyContext(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined,
  target: ReplyTarget | null,
  deps: ResolveLarkReplyDeps = {}
): Promise<ActiveLarkReplyContext | null> {
  if (
    !runtime.bots.enabled() ||
    (target && target.key.source !== 'lark' && target.bot?.kind !== 'bot-chat') ||
    (!target && !sessionId)
  ) {
    return null
  }
  const host = await resolveLarkHost(runtime)
  if (!host) {
    return null
  }
  const bots = runtime.bots.list()
  if (target?.bot?.kind === 'bot' && target.key.source === 'lark') {
    const bot =
      target.turnId !== null
        ? bots.find(
            (entry) =>
              entry.id === target.bot?.botId &&
              folderWorkspaceKey(entry.folderWorkspaceId) === target.worktreeId
          )
        : undefined
    return bot ? resolveContextForExternalId(host, bot, target.key.externalId, target.place) : null
  }
  if (!sessionId || (target?.bot && target.bot.kind !== 'bot-chat')) {
    return null
  }
  const bot = target?.bot
    ? bots.find(
        (entry) =>
          entry.id === target.bot?.botId &&
          folderWorkspaceKey(entry.folderWorkspaceId) === target.worktreeId
      )
    : botOfSession(runtime.bots, sessionId)
  if (!bot) {
    return null
  }
  const externalId = await resolveHomeChatLarkExternalId(runtime, sessionId, target, deps)
  return externalId ? resolveContextForExternalId(host, bot, externalId, target?.place) : null
}

/** Rejects `connector.act` file-reply staging on Lark-woken turns before Orca Cloud checks. */
export async function throwIfLocalLarkReplyRequired(
  runtime: OrcaRuntimeService,
  sessionId: string,
  verb: string,
  args: { upload?: unknown; files?: unknown }
): Promise<void> {
  if (verb !== 'reply' || (args.upload === undefined && args.files === undefined)) {
    return
  }
  const target = runtime.getExternalConversationSeam()?.replyTarget(chatPaneKey(sessionId)) ?? null
  if (await resolveActiveLarkReplyContext(runtime, sessionId, target)) {
    throw new ConnectorActError(
      LARK_LOCAL_REPLY_REQUIRED,
      'Local Feishu / Lark turn requires bots.lark.cliReply.'
    )
  }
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
  input: { replyId: string; text?: string; filePaths?: readonly string[]; sessionId?: string }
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
    const host = await resolveLarkHost(runtime)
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
      filePaths: input.filePaths,
      mode: 'card',
      replyId: input.replyId
    })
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
  sessionId: string,
  ref: string,
  emoji: string
): Promise<{ ok: true }> {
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
  const host = await resolveLarkHost(runtime)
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
