// Caller-turn authorization guard for creating, modifying, or toggling automations that deliver to Feishu/Lark.
import type { AutomationBotResultsTo } from '../../shared/automation-bot-target'
import { parseLarkAutomationTarget } from '../../shared/automations/lark-results-target'
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../bots/bot-look-around-policy'
import { InvalidArgumentError, type RpcContext } from '../runtime/rpc/core'
import { resolveLarkActorCaller, type ResolvedLarkActor } from './lark-cli-caller'
import { assertLarkSessionActionAllowed, type LarkSessionTurnReader } from './lark-proactive-guard'

const NON_OWNER_LARK_AUTOMATION_REFUSAL =
  'Cannot configure or modify a Feishu / Lark automation target during an external, non-owner, or unverified turn.'

export function isLarkResultsTarget(
  resultsTo: AutomationBotResultsTo | undefined
): resultsTo is { lark: string } {
  return typeof resultsTo === 'object' && resultsTo !== null && 'lark' in resultsTo
}

/**
 * Guards `automation.create`, `automation.update`, and webhook pause/resume/delete whenever a Feishu/Lark
 * destination is set, changed, or toggled. Pure human owner UI/CLI (no agent/terminal/dispatch clues) passes;
 * non-owner turns, look-around, tidy-up, terminal workers with expired dispatches, and forged/unverified
 * agent calls are refused fail-closed.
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

  let actor: ResolvedLarkActor
  try {
    actor = resolveLarkActorCaller(context, { callerSessionId })
  } catch {
    throw new InvalidArgumentError(NON_OWNER_LARK_AUTOMATION_REFUSAL)
  }

  if (actor.kind === 'owner') {
    return
  }
  if (context.runtime.lookAround?.botOfTidyUp(actor.botSessionId)) {
    throw new InvalidArgumentError(REPLY_ONLY_REFUSAL)
  }
  if (context.runtime.lookAround?.botOfLook(actor.botSessionId)) {
    throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
  }
  if (targetBotId && actor.bot.id !== targetBotId) {
    throw new InvalidArgumentError(NON_OWNER_LARK_AUTOMATION_REFUSAL)
  }

  try {
    await assertLarkSessionActionAllowed(
      readTurn
        ? {
            runtime: context.runtime,
            callerSessionId: actor.botSessionId,
            verb: 'write',
            workerDispatch: actor.workerDispatch,
            readTurn
          }
        : {
            runtime: context.runtime,
            callerSessionId: actor.botSessionId,
            verb: 'write',
            workerDispatch: actor.workerDispatch
          }
    )
  } catch (error) {
    throw new InvalidArgumentError(
      error instanceof Error ? error.message : NON_OWNER_LARK_AUTOMATION_REFUSAL
    )
  }
}
