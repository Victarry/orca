import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import type { BotRunDeliveryDependencies, BotRunResult } from './bot-run-results'

/** The run's conversation as the Chat shows the sender of its result. */
export function runSender(sessionId: string, name: string): AgentMessageSource {
  return {
    kind: 'agent',
    senders: isOrcaSessionId(sessionId)
      ? [
          {
            party: {
              address: formatOrcaSessionAddress(sessionId),
              terminalHandle: null,
              orcaSessionId: sessionId
            },
            name
          }
        ]
      : [],
    orchestration: null
  }
}

/** Why the result can't wake an Orca bot it mentions, said in the run where it shows. */
export async function noteNotices(
  deps: Pick<BotRunDeliveryDependencies, 'noteToRun'>,
  result: Pick<BotRunResult, 'sessionId' | 'run'>,
  notices: readonly string[] | undefined
): Promise<void> {
  if (!notices?.length) {
    return
  }
  await deps
    .noteToRun(result.sessionId, `result-notices:${result.run.id}`, notices.join('\n'))
    .catch((noteError: unknown) =>
      console.warn('[bots] could not note a result’s notices in its run', noteError)
    )
}
