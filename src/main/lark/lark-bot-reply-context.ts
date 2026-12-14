// Turn/context resolution and frozen ticket issuance for local Feishu/Lark `orca bot reply`.
import { randomUUID } from 'node:crypto'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botOfSession } from '../bots/bot-session-tabs'
import { chatPaneKey } from '../external-conversations/external-conversation-chat'
import type { ReplyTarget } from '../external-conversations/external-conversation-types'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcContext } from '../runtime/rpc/core'
import { ConnectorActError } from '../runtime/rpc/methods/connector-act-error'
import { readBotTurn } from '../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import { resolveBotAllowedFileRoots, verifyMatchedSessionCaller } from './lark-cli-caller'
import type { LarkHostService } from './lark-host-service'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { LarkSessionTurnReader } from './lark-proactive-guard'
import {
  buildLarkContainerDestination,
  extractLarkExternalIdFromOpener,
  parseLarkMessageRef,
  type ResolvedLarkDestination
} from './lark-proactive-target'
import {
  issueLarkReplyTicket,
  validateLarkReplyTicket,
  type LarkAuthoritativeTurnSnapshot,
  type LarkPublishedWorkSnapshot
} from './lark-reply-tickets'
import { larkConnectorOn } from './lark-switch'

export const LARK_LOCAL_REPLY_REQUIRED = 'lark_local_reply_required'

export type ActiveLarkReplyContext = {
  botId: string
  botName: string
  appId: string
  externalId: string
  destination: ResolvedLarkDestination
  place: string
  isHomeChat: boolean
  activeTurnId: string | null
  openerItemId: string | null
  seamTurnId: number | null
}

type PublishedWorkLookup = {
  publishedWork(sessionId: string): LarkPublishedWorkSnapshot | undefined
}

export type ResolveLarkReplyDeps = {
  structuredHost?: () => PublishedWorkLookup | null
  readTurn?: LarkSessionTurnReader
  readAuthoritativeTurn?: (sessionId: string) => LarkAuthoritativeTurnSnapshot | null
}

export async function resolveLarkHostForReply(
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
  meta: {
    fallbackPlace?: string
    isHomeChat: boolean
    activeTurnId: string | null
    openerItemId: string | null
    seamTurnId: number | null
  }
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
    externalId,
    destination,
    place: meta.fallbackPlace || destination.label,
    isHomeChat: meta.isHomeChat,
    activeTurnId: meta.activeTurnId,
    openerItemId: meta.openerItemId,
    seamTurnId: meta.seamTurnId
  }
}

async function resolveHomeChatLarkExternalId(
  runtime: OrcaRuntimeService,
  sessionId: string,
  target: ReplyTarget | null,
  work: LarkPublishedWorkSnapshot | undefined,
  deps: ResolveLarkReplyDeps
): Promise<string | null> {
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
  const host = await resolveLarkHostForReply(runtime)
  if (!host) {
    return null
  }
  const work = sessionId
    ? (deps.structuredHost ?? getStructuredAgentSessionHost)()?.publishedWork(sessionId)
    : undefined
  const activeTurnId = work?.activeTurn?.turnId ?? null
  const openerItemId = work?.activeTurnOpener?.itemId ?? null
  const seamTurnId = target?.turnId ?? null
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
    return bot
      ? resolveContextForExternalId(host, bot, target.key.externalId, {
          fallbackPlace: target.place,
          isHomeChat: false,
          activeTurnId,
          openerItemId,
          seamTurnId
        })
      : null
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
  const externalId = await resolveHomeChatLarkExternalId(runtime, sessionId, target, work, deps)
  return externalId
    ? resolveContextForExternalId(host, bot, externalId, {
        fallbackPlace: target?.place,
        isHomeChat: true,
        activeTurnId,
        openerItemId,
        seamTurnId
      })
    : null
}

/** Rejects `connector.act` file-reply staging on Lark-woken turns and freezes a short-lived reply ticket. */
export async function throwIfLocalLarkReplyRequired(
  runtime: OrcaRuntimeService,
  context: Pick<RpcContext, 'orchestrationCaller' | 'pairedDeviceId' | 'callerScope'>,
  sessionId: string,
  verb: string,
  args: { upload?: unknown; files?: unknown; postId?: string },
  deps: ResolveLarkReplyDeps = {}
): Promise<void> {
  if (verb !== 'reply' || (args.upload === undefined && args.files === undefined)) {
    return
  }
  const target = runtime.getExternalConversationSeam()?.replyTarget(chatPaneKey(sessionId)) ?? null
  const active = await resolveActiveLarkReplyContext(runtime, sessionId, target, deps)
  if (!active) {
    return
  }
  const verifiedSessionId = verifyMatchedSessionCaller(context, sessionId)
  if (!verifiedSessionId) {
    throw new ConnectorActError(
      'connector_refused',
      'Cannot reply on a Feishu / Lark turn for an unverified or different session.'
    )
  }
  const replyId = args.postId ?? randomUUID()
  const ticket = issueLarkReplyTicket({
    sessionId: verifiedSessionId,
    botId: active.botId,
    botName: active.botName,
    appId: active.appId,
    externalId: active.externalId,
    destination: active.destination,
    place: active.place,
    replyId,
    isHomeChat: active.isHomeChat,
    activeTurnId: active.activeTurnId,
    openerItemId: active.openerItemId,
    seamTurnId: active.seamTurnId
  })
  const bot = runtime.bots.list().find((entry) => entry.id === active.botId)
  const allowedFileRoots = bot
    ? resolveBotAllowedFileRoots(runtime, bot, verifiedSessionId, verifiedSessionId)
    : undefined
  throw new ConnectorActError(
    LARK_LOCAL_REPLY_REQUIRED,
    'Local Feishu / Lark turn requires bots.lark.cliReply.',
    {
      larkReplyTicket: ticket.ticket,
      replyId: ticket.replyId,
      ...(allowedFileRoots?.length ? { allowedFileRoots } : {})
    }
  )
}

/** Validates a frozen reply ticket against the current active turn without re-addressing to another chat. */
export function resolveFrozenLarkReplyContext(
  runtime: Pick<OrcaRuntimeService, 'getExternalConversationSeam'>,
  input: {
    ticketId: string
    verifiedSessionId: string
    replyId: string
    now?: number
  },
  deps: Pick<ResolveLarkReplyDeps, 'structuredHost' | 'readAuthoritativeTurn'> = {}
): ActiveLarkReplyContext {
  const currentWork = (deps.structuredHost ?? getStructuredAgentSessionHost)()?.publishedWork(
    input.verifiedSessionId
  )
  const currentTarget =
    runtime.getExternalConversationSeam?.()?.replyTarget(chatPaneKey(input.verifiedSessionId)) ??
    null
  const authoritativeTurn =
    currentWork === undefined
      ? (deps.readAuthoritativeTurn?.(input.verifiedSessionId) ?? null)
      : null
  const frozen = validateLarkReplyTicket({
    ticketId: input.ticketId,
    verifiedSessionId: input.verifiedSessionId,
    replyId: input.replyId,
    currentWork,
    currentTarget,
    authoritativeTurn,
    now: input.now
  })
  return {
    botId: frozen.botId,
    botName: frozen.botName,
    appId: frozen.appId,
    externalId: frozen.externalId,
    destination: frozen.destination,
    place: frozen.place,
    isHomeChat: frozen.isHomeChat,
    activeTurnId: frozen.activeTurnId,
    openerItemId: frozen.openerItemId,
    seamTurnId: frozen.seamTurnId
  }
}
