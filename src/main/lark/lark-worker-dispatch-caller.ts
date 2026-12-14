// Active worker dispatch lookup and terminal launch-token verification for Feishu/Lark callers.
import { createHash, timingSafeEqual } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import type { OrchestrationCompatibilityEvidence } from '../../shared/orchestration/orchestration-compatibility-evidence'
import { botOfSession } from '../bots/bot-session-tabs'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { creatorSession } from '../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import type { LarkStampedAsker } from './lark-worker-scope'

function safeHexEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  return a.byteLength === b.byteLength && timingSafeEqual(a, b)
}

export function parseStampedAskers(
  raw: string | null | undefined
): readonly LarkStampedAsker[] | null {
  if (raw === null || raw === undefined) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch_contexts.acts_for only stores serialized BotRequestAsker/LarkStampedAsker[].
    return Array.isArray(parsed) ? (parsed as LarkStampedAsker[]) : [{ kind: 'unknown' }]
  } catch {
    return [{ kind: 'unknown' }]
  }
}

export function directBotForSession(runtime: OrcaRuntimeService, sessionId: string): Bot | null {
  const direct = botOfSession(runtime.bots, sessionId)
  if (direct) {
    return direct
  }
  const lookBotId =
    runtime.lookAround?.botOfLook(sessionId) ?? runtime.lookAround?.botOfTidyUp(sessionId) ?? null
  return lookBotId ? (runtime.bots.list().find((entry) => entry.id === lookBotId) ?? null) : null
}

export function resolveWorkerDispatchForSender(
  runtime: OrcaRuntimeService,
  sender: {
    address: string
    paneKey?: string | null
    dispatchId?: string
    launchToken?: string
    evidence?: OrchestrationCompatibilityEvidence
  }
): {
  dispatchId: string
  creatorSessionId: string | null
  creatorBot: Bot | null
  stampedAskers: readonly LarkStampedAsker[] | null
} | null {
  const db = runtime.getOrchestrationDb?.()
  if (!db) {
    return null
  }
  const terminalHandle = sender.evidence?.terminalHandle
  if (
    terminalHandle &&
    sender.evidence?.paneKey &&
    sender.launchToken &&
    runtime.getOrchestrationDispatchAuthority?.(terminalHandle) &&
    runtime.verifyOrchestrationCompatibilityCaller &&
    !runtime.verifyOrchestrationCompatibilityCaller(sender.evidence, {
      currentRuntimeLaunchSufficient: true
    })
  ) {
    throw new Error(
      'Worker terminal launch attestation failed; refusing unverified Feishu / Lark request.'
    )
  }
  const directDispatch = db.getActiveDispatchForIdentity(
    sender.address,
    sender.paneKey ?? undefined
  )
  if (!directDispatch) {
    return null
  }
  if (sender.dispatchId && directDispatch.id !== sender.dispatchId) {
    throw new Error('Worker dispatch ID does not match the active dispatch for this terminal.')
  }
  if (directDispatch.launch_token_hash) {
    if (!sender.launchToken) {
      throw new Error(
        'Missing worker terminal launch token for an authenticated dispatch; refusing request.'
      )
    }
    const providedHash = createHash('sha256').update(sender.launchToken).digest('hex')
    if (!safeHexEqual(providedHash, directDispatch.launch_token_hash)) {
      throw new Error('Worker terminal launch token does not match the active dispatch.')
    }
  }
  const creator = creatorSession(db, {
    address: sender.address,
    terminalHandle: terminalHandle ?? null,
    paneKey: sender.paneKey ?? null,
    orcaSessionId: null
  })
  const creatorBot = creator.sessionId ? directBotForSession(runtime, creator.sessionId) : null
  return {
    dispatchId: creator.dispatchId ?? directDispatch.id,
    creatorSessionId: creator.sessionId,
    creatorBot,
    stampedAskers: parseStampedAskers(directDispatch.acts_for)
  }
}
