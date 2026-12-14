// Host-side caller verification for Feishu/Lark CLI, connectors, and automation RPCs (fail-closed).
import { botOfAddress } from '../../shared/bot-roster'
import { botLarkApps, type Bot } from '../../shared/bot-types'
import { BOT_TOKEN_ENDED, botOfToken } from '../bots/bot-of-caller'
import { sameSession } from '../bots/bot-turn-for'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { sessionCallerOf } from '../runtime/orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../runtime/rpc/core'
import type { LarkHostService } from './lark-host-service'
import { directBotForSession, resolveWorkerDispatchForSender } from './lark-worker-dispatch-caller'
import type { LarkStampedAsker } from './lark-worker-scope'

export { resolveBotAllowedFileRoots } from './lark-bot-file-roots'

export type LarkWorkerDispatchContext = {
  dispatchId: string
  stampedAskers: readonly LarkStampedAsker[] | null
}

export type ResolvedLarkActor =
  | { kind: 'owner' }
  | {
      kind: 'bot-session'
      bot: Bot
      /** Bot chat session whose turn/lookAround policy governs this call (or root creator bot session). */
      botSessionId: string
      /** Verified calling session or worker identity. */
      callerSessionId: string
      workerDispatch?: LarkWorkerDispatchContext
    }

export type ResolvedLarkCliCaller =
  | { kind: 'owner'; bot: Bot }
  | Extract<ResolvedLarkActor, { kind: 'bot-session' }>

function assertRequestedBotMatches(bots: readonly Bot[], ownBot: Bot, requested?: string): void {
  if (!requested) {
    return
  }
  const found = botOfAddress(bots, requested)
  if (!found || found.id !== ownBot.id) {
    throw new Error(
      `Cannot target another bot ("${requested}") from bot "${ownBot.name}"'s session.`
    )
  }
}

function hasAnyCallerEvidence(
  context: Pick<RpcContext, 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'>,
  callerSessionId: string | undefined
): boolean {
  if (callerSessionId !== undefined || context.orchestrationCaller !== undefined) {
    return true
  }
  const ev = context.orchestrationCompatibilityEvidence
  return Boolean(
    ev &&
    (ev.agentSessionId !== undefined ||
      ev.callerToken !== undefined ||
      ev.spawnToken !== undefined ||
      ev.botToolsToken !== undefined ||
      ev.structuredSession === true ||
      ev.terminalHandle !== undefined ||
      ev.paneKey !== undefined ||
      ev.launchToken !== undefined ||
      ev.dispatchId !== undefined ||
      ev.host !== undefined)
  )
}

function resolveBotTokenCheck(
  runtime: OrcaRuntimeService,
  botToolsToken: string | undefined
): Bot | null {
  if (!botToolsToken) {
    return null
  }
  const byToken = botOfToken(runtime, botToolsToken, undefined)
  if (byToken.kind === 'ended') {
    throw new Error(BOT_TOKEN_ENDED)
  }
  return byToken.kind === 'bot' ? byToken.bot : null
}

/** Verifies that the RPC caller's host-proven session matches `sessionId` (fail-closed). */
export function verifyMatchedSessionCaller(
  context: Pick<RpcContext, 'orchestrationCaller' | 'pairedDeviceId' | 'callerScope'>,
  sessionId: string | undefined
): string | null {
  if (!sessionId || context.pairedDeviceId !== undefined) {
    return null
  }
  if (
    context.callerScope &&
    context.callerScope.kind !== 'owner' &&
    context.callerScope.kind !== 'runtime-paired'
  ) {
    return null
  }
  const verified = sessionCallerOf(context.orchestrationCaller)?.sessionId
  if (!verified || !sameSession(verified, sessionId)) {
    return null
  }
  return verified
}

/** Stable owner fingerprint for binding chunked file uploads to the caller that staged them. */
export function callerUploadOwnerKey(
  context: Pick<RpcContext, 'pairedDeviceId'>,
  caller: ResolvedLarkCliCaller
): string {
  if (caller.kind === 'bot-session') {
    return `session:${caller.callerSessionId}`
  }
  return context.pairedDeviceId ? `paired:${context.pairedDeviceId}` : 'local-owner'
}

/**
 * Resolves pure human owner vs verified Bot/worker session.
 * Any agent, terminal, or dispatch clue that fails verification is rejected fail-closed (never falls back to owner).
 */
export function resolveLarkActorCaller(
  context: RpcContext,
  input: { callerSessionId?: string; bot?: string } = {}
): ResolvedLarkActor {
  if (
    context.callerScope &&
    context.callerScope.kind !== 'owner' &&
    context.callerScope.kind !== 'runtime-paired'
  ) {
    throw new Error('Feishu / Lark access is not available for this caller scope.')
  }
  const rawEvidence = context.orchestrationCompatibilityEvidence
  if (!hasAnyCallerEvidence(context, input.callerSessionId)) {
    return { kind: 'owner' }
  }
  if (context.pairedDeviceId !== undefined) {
    throw new Error(
      'Cannot verify agent session identity for this Feishu / Lark request; session evidence is missing or invalid.'
    )
  }
  if (rawEvidence?.host !== undefined) {
    throw new Error(
      'Cannot verify agent session identity across an SSH or WSL shell; refusing Feishu / Lark request.'
    )
  }
  const verifiedSession = sessionCallerOf(context.orchestrationCaller)
  if (input.callerSessionId !== undefined) {
    if (!verifiedSession) {
      throw new Error(
        'Cannot verify agent session identity for this Feishu / Lark request; session evidence is missing or invalid.'
      )
    }
    if (!sameSession(verifiedSession.sessionId, input.callerSessionId)) {
      throw new Error(
        'Caller session mismatch: this agent session cannot act on behalf of another session.'
      )
    }
  }
  const tokenBot = resolveBotTokenCheck(context.runtime, rawEvidence?.botToolsToken)
  const bots = context.runtime.bots.list()

  if (verifiedSession) {
    const directBot = directBotForSession(context.runtime, verifiedSession.sessionId)
    if (directBot) {
      if (tokenBot && tokenBot.id !== directBot.id) {
        throw new Error('Bot tool token does not match the calling bot session.')
      }
      assertRequestedBotMatches(bots, directBot, input.bot)
      return {
        kind: 'bot-session',
        bot: directBot,
        botSessionId: verifiedSession.sessionId,
        callerSessionId: verifiedSession.sessionId
      }
    }
    const worker = resolveWorkerDispatchForSender(context.runtime, {
      address: verifiedSession.address,
      paneKey: verifiedSession.paneKey,
      dispatchId: rawEvidence?.dispatchId
    })
    if (worker?.creatorBot && worker.creatorSessionId) {
      if (tokenBot && tokenBot.id !== worker.creatorBot.id) {
        throw new Error('Bot tool token does not match the worker dispatch creator bot.')
      }
      assertRequestedBotMatches(bots, worker.creatorBot, input.bot)
      return {
        kind: 'bot-session',
        bot: worker.creatorBot,
        botSessionId: worker.creatorSessionId,
        callerSessionId: verifiedSession.sessionId,
        workerDispatch: { dispatchId: worker.dispatchId, stampedAskers: worker.stampedAskers }
      }
    }
    throw new Error(
      'This agent session is not linked to a bot with Feishu / Lark access; refusing to fall back to owner privileges.'
    )
  }

  if (
    rawEvidence?.agentSessionId !== undefined ||
    rawEvidence?.structuredSession === true ||
    rawEvidence?.callerToken !== undefined ||
    rawEvidence?.spawnToken !== undefined
  ) {
    throw new Error(
      'Cannot verify agent session evidence for this Feishu / Lark request; refusing unverified caller.'
    )
  }

  if (
    rawEvidence?.terminalHandle ||
    rawEvidence?.paneKey ||
    rawEvidence?.launchToken ||
    rawEvidence?.dispatchId
  ) {
    const worker = resolveWorkerDispatchForSender(context.runtime, {
      address: rawEvidence.terminalHandle ?? '',
      paneKey: rawEvidence.paneKey ?? null,
      dispatchId: rawEvidence.dispatchId,
      launchToken: rawEvidence.launchToken,
      evidence: rawEvidence
    })
    if (worker?.creatorBot && worker.creatorSessionId) {
      if (tokenBot && tokenBot.id !== worker.creatorBot.id) {
        throw new Error('Bot tool token does not match the worker dispatch creator bot.')
      }
      assertRequestedBotMatches(bots, worker.creatorBot, input.bot)
      return {
        kind: 'bot-session',
        bot: worker.creatorBot,
        botSessionId: worker.creatorSessionId,
        callerSessionId: rawEvidence.terminalHandle ?? rawEvidence.paneKey ?? worker.dispatchId,
        workerDispatch: { dispatchId: worker.dispatchId, stampedAskers: worker.stampedAskers }
      }
    }
    throw new Error(
      'This worker terminal has no active bot-owned dispatch (missing, expired, or unlinked); refusing to fall back to owner privileges.'
    )
  }

  throw new Error(
    'Cannot verify agent caller evidence for this Feishu / Lark request; refusing unverified caller.'
  )
}

/** Resolves human owner CLI vs verified Bot/worker session; fails closed on forged or unlinked agents. */
export async function resolveLarkCliCaller(
  context: RpcContext,
  host: Pick<LarkHostService, 'listAppStates'>,
  input: { callerSessionId?: string; bot?: string }
): Promise<ResolvedLarkCliCaller> {
  context.runtime.bots.assertEnabled()
  const actor = resolveLarkActorCaller(context, input)
  if (actor.kind === 'bot-session') {
    return actor
  }
  const bots = context.runtime.bots.list()
  if (input.bot) {
    const found = botOfAddress(bots, input.bot)
    if (!found) {
      throw new Error(`Bot not found: "${input.bot}".`)
    }
    return { kind: 'owner', bot: found }
  }
  const linkedBotIds = new Set((await host.listAppStates()).map((app) => app.botId))
  const candidates = bots.filter(
    (entry) => botLarkApps(entry).length > 0 || linkedBotIds.has(entry.id)
  )
  if (candidates.length === 1) {
    return { kind: 'owner', bot: candidates[0]! }
  }
  if (candidates.length === 0) {
    throw new Error('No bot on this host has a connected Feishu / Lark app.')
  }
  const names = candidates.map((entry) => entry.name).join(', ')
  throw new Error(`Multiple bots have Feishu / Lark apps (${names}). Pass --bot <name|id>.`)
}
