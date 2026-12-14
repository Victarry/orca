// Host-side caller verification for Feishu/Lark CLI & reply RPCs (owner CLI vs verified bot/worker).
import { join } from 'node:path'
import { botOfAddress } from '../../shared/bot-roster'
import { botLarkApps, type Bot } from '../../shared/bot-types'
import type { BotRequestAsker } from '../../shared/bots/bot-acts-for'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botsRootFolder } from '../bots/bot-home'
import { botOfSession } from '../bots/bot-session-tabs'
import { sameSession } from '../bots/bot-turn-for'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { nativeChatScratchFolderFor } from '../native-chat/conversation-files/native-chat-scratch-folder'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { sessionCallerOf } from '../runtime/orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../runtime/rpc/core'
import { creatorSession } from '../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import type { LarkHostService } from './lark-host-service'

export type LarkWorkerDispatchContext = {
  dispatchId: string
  stampedAskers: readonly BotRequestAsker[] | null
}

export type ResolvedLarkCliCaller =
  | { kind: 'owner'; bot: Bot }
  | {
      kind: 'bot-session'
      bot: Bot
      /** Bot chat session whose turn/lookAround policy governs this call (or root creator bot session). */
      botSessionId: string
      /** Verified calling session or worker identity. */
      callerSessionId: string
      workerDispatch?: LarkWorkerDispatchContext
    }

function parseStampedAskers(raw: string | null | undefined): readonly BotRequestAsker[] | null {
  if (raw === null || raw === undefined) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch_contexts.acts_for only stores serialized BotRequestAsker[].
    return Array.isArray(parsed) ? (parsed as BotRequestAsker[]) : [{ kind: 'unknown' }]
  } catch {
    return [{ kind: 'unknown' }]
  }
}

function directBotForSession(runtime: OrcaRuntimeService, sessionId: string): Bot | null {
  const direct = botOfSession(runtime.bots, sessionId)
  if (direct) {
    return direct
  }
  const lookBotId =
    runtime.lookAround?.botOfLook(sessionId) ?? runtime.lookAround?.botOfTidyUp(sessionId) ?? null
  return lookBotId ? (runtime.bots.list().find((entry) => entry.id === lookBotId) ?? null) : null
}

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

function resolveWorkerDispatchForSender(
  runtime: OrcaRuntimeService,
  sender: { address: string; paneKey?: string | null }
): {
  dispatchId: string
  creatorSessionId: string | null
  creatorBot: Bot | null
  stampedAskers: readonly BotRequestAsker[] | null
} | null {
  const db = runtime.getOrchestrationDb?.()
  if (!db) {
    return null
  }
  const directDispatch = db.getActiveDispatchForIdentity(
    sender.address,
    sender.paneKey ?? undefined
  )
  if (!directDispatch) {
    return null
  }
  const creator = creatorSession(db, {
    address: sender.address,
    terminalHandle: null,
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

/** Resolves human owner CLI vs verified Bot/worker session; fails closed on forged or unlinked agents. */
export async function resolveLarkCliCaller(
  context: RpcContext,
  host: Pick<LarkHostService, 'listAppStates'>,
  input: { callerSessionId?: string; bot?: string }
): Promise<ResolvedLarkCliCaller> {
  if (
    context.callerScope &&
    context.callerScope.kind !== 'owner' &&
    context.callerScope.kind !== 'runtime-paired'
  ) {
    throw new Error('Feishu / Lark CLI is not available for this caller scope.')
  }
  context.runtime.bots.assertEnabled()
  const bots = context.runtime.bots.list()
  const verifiedSession = sessionCallerOf(context.orchestrationCaller)
  const rawEvidence = context.orchestrationCompatibilityEvidence

  if (input.callerSessionId !== undefined) {
    if (context.pairedDeviceId !== undefined || !verifiedSession) {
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
  if (rawEvidence?.agentSessionId !== undefined && !verifiedSession) {
    throw new Error(
      'Cannot verify agent session evidence for this Feishu / Lark request; refusing unverified caller.'
    )
  }

  if (verifiedSession) {
    const directBot = directBotForSession(context.runtime, verifiedSession.sessionId)
    if (directBot) {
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
      paneKey: verifiedSession.paneKey
    })
    if (worker?.creatorBot && worker.creatorSessionId) {
      assertRequestedBotMatches(bots, worker.creatorBot, input.bot)
      return {
        kind: 'bot-session',
        bot: worker.creatorBot,
        botSessionId: worker.creatorSessionId,
        callerSessionId: verifiedSession.sessionId,
        workerDispatch: {
          dispatchId: worker.dispatchId,
          stampedAskers: worker.stampedAskers
        }
      }
    }
    throw new Error(
      'This agent session is not linked to a bot with Feishu / Lark access; refusing to fall back to owner privileges.'
    )
  }

  if (
    context.pairedDeviceId === undefined &&
    (rawEvidence?.terminalHandle || rawEvidence?.paneKey)
  ) {
    const worker = resolveWorkerDispatchForSender(context.runtime, {
      address: rawEvidence.terminalHandle ?? '',
      paneKey: rawEvidence.paneKey ?? null
    })
    if (worker) {
      if (worker.creatorBot && worker.creatorSessionId) {
        assertRequestedBotMatches(bots, worker.creatorBot, input.bot)
        return {
          kind: 'bot-session',
          bot: worker.creatorBot,
          botSessionId: worker.creatorSessionId,
          callerSessionId: rawEvidence.terminalHandle ?? rawEvidence.paneKey ?? worker.dispatchId,
          workerDispatch: {
            dispatchId: worker.dispatchId,
            stampedAskers: worker.stampedAskers
          }
        }
      }
      throw new Error(
        'This worker terminal is not linked to a bot with Feishu / Lark access; refusing to fall back to owner privileges.'
      )
    }
  }

  // Pure human owner terminal CLI (local or paired owner device, no agent session or worker dispatch).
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

/** Allowed realpath roots when a bot/worker session supplies host `filePaths` for outbound upload. */
export function resolveBotAllowedFileRoots(
  runtime: Pick<OrcaRuntimeService, 'listFolderWorkspaces' | 'listRepos'>,
  bot: Pick<Bot, 'folder' | 'folderWorkspaceId'>,
  callerSessionId: string,
  botSessionId: string
): string[] {
  const roots = new Set<string>()
  const folders = runtime.listFolderWorkspaces?.() ?? []
  const botFolder = folders.find((entry) => entry.id === bot.folderWorkspaceId)
  if (botFolder?.folderPath) {
    roots.add(botFolder.folderPath)
  }
  if (bot.folder) {
    try {
      roots.add(join(botsRootFolder(), bot.folder))
    } catch {
      // Ignore if bots root is unavailable in test stubs.
    }
  }
  const store = getStructuredAgentSessionHost()?.deps?.store
  for (const sessionId of new Set([callerSessionId, botSessionId])) {
    const location = store?.getConversation(sessionId)?.location
    if (location?.workspaceKind === 'folder') {
      const folder = folders.find(
        (entry) =>
          folderWorkspaceKey(entry.id) === location.workspaceId || entry.id === location.workspaceId
      )
      if (folder?.folderPath) {
        roots.add(folder.folderPath)
      }
    } else if (location?.workspaceKind === 'git-worktree') {
      const sep = location.workspaceId.indexOf('::')
      if (sep > 0) {
        const repoId = location.workspaceId.slice(0, sep)
        const wtPath = location.workspaceId.slice(sep + 2)
        const repos = runtime.listRepos?.() ?? []
        if (wtPath && (repos.length === 0 || repos.some((r) => r.id === repoId))) {
          roots.add(wtPath)
        }
      }
    }
    try {
      roots.add(nativeChatScratchFolderFor(getProfileUserDataPath(), sessionId))
    } catch {
      // Ignore if profile userData path is unavailable in minimal unit tests.
    }
  }
  const attachmentRoot = getAgentSessionAttachmentStore()?.rootDir
  if (attachmentRoot) {
    roots.add(attachmentRoot)
  }
  return [...roots]
}
