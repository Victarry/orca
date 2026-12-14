// Caller-turn authorization guard for creating or modifying automations that deliver to Feishu/Lark.
import type { AutomationBotResultsTo } from '../../shared/automation-bot-target'
import { parseLarkAutomationTarget } from '../../shared/automations/lark-results-target'
import { sameSession } from '../bots/bot-turn-for'
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../bots/bot-look-around-policy'
import { botOfSession } from '../bots/bot-session-tabs'
import { sessionCallerOf } from '../runtime/orchestration/addressing/orchestration-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../runtime/rpc/core'
import { creatorSession } from '../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import { assertLarkSessionActionAllowed, type LarkSessionTurnReader } from './lark-proactive-guard'

const NON_OWNER_LARK_AUTOMATION_REFUSAL =
  'Cannot configure or modify a Feishu / Lark automation target during an external, non-owner, or unverified turn.'

export function isLarkResultsTarget(
  resultsTo: AutomationBotResultsTo | undefined
): resultsTo is { lark: string } {
  return typeof resultsTo === 'object' && resultsTo !== null && 'lark' in resultsTo
}

function parseStampedAskers(raw: string | null | undefined) {
  if (raw === null || raw === undefined) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : [{ kind: 'unknown' as const }]
  } catch {
    return [{ kind: 'unknown' as const }]
  }
}

/**
 * Guards `automation.create` and `automation.update` whenever a Feishu/Lark destination is set or changed.
 * Owner offline UI and pure human owner CLI (no session / worker evidence) pass; non-owner, look-around,
 * tidy-up, and forged/unverified agent calls are refused fail-closed.
 */
export async function assertAutomationLarkTargetAllowed(input: {
  context: RpcContext
  callerSessionId?: string
  targetBotId?: string
  larkTarget: string
  readTurn?: LarkSessionTurnReader
}): Promise<void> {
  const { context, callerSessionId, targetBotId, larkTarget, readTurn } = input
  if (!parseLarkAutomationTarget(larkTarget)) {
    throw new InvalidArgumentError(
      'Results go to Feishu / Lark by owner, oc_<chatId>, <appId>:owner, or <appId>:oc_<chatId>.'
    )
  }
  if (
    context.callerScope &&
    context.callerScope.kind !== 'owner' &&
    context.callerScope.kind !== 'runtime-paired'
  ) {
    throw new InvalidArgumentError(NON_OWNER_LARK_AUTOMATION_REFUSAL)
  }
  const verifiedSession = sessionCallerOf(context.orchestrationCaller)
  const rawEvidence = context.orchestrationCompatibilityEvidence

  if (callerSessionId !== undefined) {
    if (context.pairedDeviceId !== undefined || !verifiedSession) {
      throw new InvalidArgumentError(NON_OWNER_LARK_AUTOMATION_REFUSAL)
    }
    if (!sameSession(verifiedSession.sessionId, callerSessionId)) {
      throw new InvalidArgumentError(NON_OWNER_LARK_AUTOMATION_REFUSAL)
    }
  }
  if (rawEvidence?.agentSessionId !== undefined && !verifiedSession) {
    throw new InvalidArgumentError(NON_OWNER_LARK_AUTOMATION_REFUSAL)
  }

  let effectiveSessionId: string | null = null
  let workerDispatch:
    | { dispatchId: string; stampedAskers: ReturnType<typeof parseStampedAskers> }
    | undefined

  if (verifiedSession) {
    const directBot = botOfSession(context.runtime.bots, verifiedSession.sessionId)
    if (context.runtime.lookAround?.botOfTidyUp(verifiedSession.sessionId)) {
      throw new InvalidArgumentError(REPLY_ONLY_REFUSAL)
    }
    if (context.runtime.lookAround?.botOfLook(verifiedSession.sessionId)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    if (directBot) {
      if (targetBotId && directBot.id !== targetBotId) {
        throw new InvalidArgumentError(NON_OWNER_LARK_AUTOMATION_REFUSAL)
      }
      effectiveSessionId = verifiedSession.sessionId
    } else {
      const db = context.runtime.getOrchestrationDb?.()
      const directDispatch = db?.getActiveDispatchForIdentity(
        verifiedSession.address,
        verifiedSession.paneKey ?? undefined
      )
      const creator = db
        ? creatorSession(db, {
            address: verifiedSession.address,
            terminalHandle: verifiedSession.terminalHandle,
            paneKey: verifiedSession.paneKey ?? null,
            orcaSessionId: verifiedSession.orcaSessionId
          })
        : null
      const creatorBot = creator?.sessionId
        ? botOfSession(context.runtime.bots, creator.sessionId)
        : null
      if (!directDispatch || !creator?.sessionId || !creatorBot) {
        throw new InvalidArgumentError(NON_OWNER_LARK_AUTOMATION_REFUSAL)
      }
      if (targetBotId && creatorBot.id !== targetBotId) {
        throw new InvalidArgumentError(NON_OWNER_LARK_AUTOMATION_REFUSAL)
      }
      effectiveSessionId = creator.sessionId
      workerDispatch = {
        dispatchId: creator.dispatchId ?? directDispatch.id,
        stampedAskers: parseStampedAskers(directDispatch.acts_for)
      }
    }
  } else if (
    context.pairedDeviceId === undefined &&
    (rawEvidence?.terminalHandle || rawEvidence?.paneKey)
  ) {
    const db = context.runtime.getOrchestrationDb?.()
    const directDispatch = db?.getActiveDispatchForIdentity(
      rawEvidence.terminalHandle ?? '',
      rawEvidence.paneKey ?? undefined
    )
    if (directDispatch && db) {
      const creator = creatorSession(db, {
        address: rawEvidence.terminalHandle ?? '',
        terminalHandle: rawEvidence.terminalHandle ?? null,
        paneKey: rawEvidence.paneKey ?? null,
        orcaSessionId: null
      })
      const creatorBot = creator.sessionId
        ? botOfSession(context.runtime.bots, creator.sessionId)
        : null
      if (!creator.sessionId || !creatorBot) {
        throw new InvalidArgumentError(NON_OWNER_LARK_AUTOMATION_REFUSAL)
      }
      if (targetBotId && creatorBot.id !== targetBotId) {
        throw new InvalidArgumentError(NON_OWNER_LARK_AUTOMATION_REFUSAL)
      }
      effectiveSessionId = creator.sessionId
      workerDispatch = {
        dispatchId: creator.dispatchId ?? directDispatch.id,
        stampedAskers: parseStampedAskers(directDispatch.acts_for)
      }
    }
  }

  // Offline Desktop UI or pure human owner CLI (no agent session / worker dispatch).
  if (!effectiveSessionId) {
    return
  }

  try {
    await assertLarkSessionActionAllowed(
      readTurn
        ? {
            runtime: context.runtime,
            callerSessionId: effectiveSessionId,
            verb: 'write',
            workerDispatch,
            readTurn
          }
        : {
            runtime: context.runtime,
            callerSessionId: effectiveSessionId,
            verb: 'write',
            workerDispatch
          }
    )
  } catch (error) {
    throw new InvalidArgumentError(
      error instanceof Error ? error.message : NON_OWNER_LARK_AUTOMATION_REFUSAL
    )
  }
}
