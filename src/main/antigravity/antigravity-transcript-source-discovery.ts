// Discovers and validates agy transcript sources (monolithic and chunked) with hard bounds.

import type { BigIntStats } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import {
  isLegacyAgentSessionAccountHome,
  type LegacyAgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import {
  antigravityConversationIdFromTranscriptPath,
  compareAntigravityChunkFileNames,
  isAntigravityChunkFileName
} from '../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import type { StructuredAgentSessionGoneRun } from '../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { isAntigravityAgyOrcaAccountHome } from './antigravity-agy-orca-home'
import { hasUnreadableCanonicalAntigravityTranscript } from './antigravity-canonical-transcript-guard'
import { isRecodeHarnessHome, readAntigravityStoreOwnerEnv } from './antigravity-external-store'
import { isAntigravityHostAccountHome } from './antigravity-host-acp'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import {
  antigravitySessionSlotDir,
  resolveAntigravitySessionSlot
} from './antigravity-session-store'

const AGY_CLI_HOME = 'antigravity-cli'
const FULL_TRANSCRIPT = 'transcript_full.jsonl'
const COMPACT_TRANSCRIPT = 'transcript.jsonl'
const MAX_TRANSCRIPT_CHUNKS = 256

export type AntigravityTranscriptSource = {
  files: readonly string[]
  chunkDir?: string
  isFullTranscript: boolean
  /** True only for the highest-priority full monolithic file so cache hits cannot mask a newer preferred source. */
  isTopPriority: boolean
  stamp: string
  cacheKey: string
}

export type FindAntigravityTranscriptResult =
  | { kind: 'found'; source: AntigravityTranscriptSource }
  | { kind: 'missing' }
  | { kind: 'too-large'; cacheKey: string }

async function statWithSignal(filePath: string, signal: AbortSignal) {
  signal.throwIfAborted()
  return waitForPromiseWithSignal(
    stat(filePath, { bigint: true }).catch(() => null),
    signal
  )
}

async function listChunkNames(
  chunkDir: string,
  signal: AbortSignal
): Promise<string[] | 'too-large' | null> {
  signal.throwIfAborted()
  const entries = await waitForPromiseWithSignal(
    readdir(chunkDir, { withFileTypes: true }).catch(() => null),
    signal
  )
  if (!entries) {
    return null
  }
  const names: string[] = []
  for (const entry of entries) {
    if (entry.isFile() && isAntigravityChunkFileName(entry.name)) {
      names.push(entry.name)
      if (names.length > MAX_TRANSCRIPT_CHUNKS) {
        return 'too-large'
      }
    }
  }
  if (names.length === 0) {
    return null
  }
  return names.sort(compareAntigravityChunkFileNames)
}

export function formatAntigravityFileStamp(
  info: Pick<BigIntStats, 'size' | 'mtimeNs' | 'ctimeNs' | 'ino'>
): string {
  return `${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.ino}`
}

async function computeFilesStamp(
  files: readonly string[],
  signal: AbortSignal
): Promise<string | null> {
  const parts: string[] = []
  for (const filePath of files) {
    const info = await statWithSignal(filePath, signal)
    if (!info?.isFile()) {
      return null
    }
    parts.push(formatAntigravityFileStamp(info))
  }
  return parts.join('|')
}

/** Recomputes a source's stamp, including verifying chunk directory membership has not changed. */
export async function revalidateAntigravitySourceStamp(
  source: AntigravityTranscriptSource,
  signal: AbortSignal
): Promise<string | null> {
  if (source.chunkDir) {
    const names = await listChunkNames(source.chunkDir, signal)
    if (!names || names === 'too-large' || names.length !== source.files.length) {
      return null
    }
    for (let index = 0; index < names.length; index++) {
      if (join(source.chunkDir, names[index]!) !== source.files[index]) {
        return null
      }
    }
  }
  return computeFilesStamp(source.files, signal)
}

async function probeLogsDir(
  logs: string,
  providerSessionId: string,
  isFullTranscript: boolean,
  isPrimaryDir: boolean,
  signal: AbortSignal
): Promise<FindAntigravityTranscriptResult | null> {
  const monoName = isFullTranscript ? FULL_TRANSCRIPT : COMPACT_TRANSCRIPT
  const filePath = join(logs, monoName)
  if (antigravityConversationIdFromTranscriptPath(filePath) === providerSessionId) {
    const stamp = await computeFilesStamp([filePath], signal)
    if (stamp !== null) {
      return {
        kind: 'found',
        source: {
          files: [filePath],
          isFullTranscript,
          isTopPriority: isFullTranscript && isPrimaryDir,
          stamp,
          cacheKey: filePath
        }
      }
    }
  }
  const chunkDir = join(logs, 'chunks', isFullTranscript ? 'transcript_full' : 'transcript')
  const names = await listChunkNames(chunkDir, signal)
  if (names === 'too-large') {
    return { kind: 'too-large', cacheKey: chunkDir }
  }
  if (!names) {
    return null
  }
  const files = names.map((name) => join(chunkDir, name))
  if (
    files.some((file) => antigravityConversationIdFromTranscriptPath(file) !== providerSessionId)
  ) {
    return null
  }
  const stamp = await computeFilesStamp(files, signal)
  if (stamp === null) {
    return null
  }
  return {
    kind: 'found',
    source: {
      files,
      chunkDir,
      isFullTranscript,
      isTopPriority: false,
      stamp,
      cacheKey: `${chunkDir}#${names.length}`
    }
  }
}

async function probeLogDirs(
  dirs: readonly string[],
  providerSessionId: string,
  primaryDir: string | undefined,
  signal: AbortSignal
): Promise<FindAntigravityTranscriptResult> {
  // Prefer full transcripts across candidate dirs; never let compact mask an oversized full source.
  let oversizedFull: Extract<FindAntigravityTranscriptResult, { kind: 'too-large' }> | null = null
  for (const logs of dirs) {
    const result = await probeLogsDir(logs, providerSessionId, true, logs === primaryDir, signal)
    if (result?.kind === 'found') {
      return result
    }
    if (result?.kind === 'too-large' && !oversizedFull) {
      oversizedFull = result
    }
  }
  if (oversizedFull) {
    return oversizedFull
  }
  let oversizedCompact: Extract<FindAntigravityTranscriptResult, { kind: 'too-large' }> | null =
    null
  for (const logs of dirs) {
    const result = await probeLogsDir(logs, providerSessionId, false, false, signal)
    if (result?.kind === 'found') {
      return result
    }
    if (result?.kind === 'too-large' && !oversizedCompact) {
      oversizedCompact = result
    }
  }
  return oversizedCompact ?? { kind: 'missing' }
}

export async function findAntigravityTranscriptSource(
  record: StructuredAgentSessionGoneRun['record'],
  providerSessionId: string,
  signal: AbortSignal
): Promise<FindAntigravityTranscriptResult> {
  const seenDirs = new Set<string>()
  const addLogsDirTo = (target: string[], appDataDir: string) => {
    const logs = join(appDataDir, 'brain', providerSessionId, '.system_generated', 'logs')
    if (!seenDirs.has(logs)) {
      seenDirs.add(logs)
      target.push(logs)
    }
  }
  const userDataPath = getProfileUserDataPath()
  const homes = [record.launchedAccount?.accountHome, record.accountHome].filter(
    (home): home is LegacyAgentSessionAccountHome =>
      Boolean(home && isLegacyAgentSessionAccountHome(home) && home.path.trim())
  )
  const hostHome = homes.find(isAntigravityHostAccountHome) ?? homes[0]
  // Derive an existing session's store authority from its own pinned account home (and explicit
  // host override), never from mutable current default-PATH settings meant for new launches.
  const explicitOwner = readAntigravityStoreOwnerEnv(process.env)
  const recodeManaged =
    explicitOwner !== null
      ? explicitOwner === 'recode'
      : Boolean(
          hostHome &&
          isAntigravityHostAccountHome(hostHome) &&
          (await isRecodeHarnessHome(dirname(hostHome.path.trim())))
        )
  const addCanonicals = (target: string[]) => {
    for (const home of homes) {
      const trimmed = home.path.trim()
      const primary = isAntigravityAgyOrcaAccountHome(home) ? ANTIGRAVITY_ACP_HOME : AGY_CLI_HOME
      const fallback = primary === ANTIGRAVITY_ACP_HOME ? AGY_CLI_HOME : ANTIGRAVITY_ACP_HOME
      addLogsDirTo(target, join(trimmed, primary))
      addLogsDirTo(target, join(trimmed, fallback))
    }
  }
  if (recodeManaged) {
    const canonicalDirs: string[] = []
    const slotDirs: string[] = []
    addCanonicals(canonicalDirs)
    if (record.sessionId) {
      addLogsDirTo(slotDirs, antigravitySessionSlotDir(userDataPath, record.sessionId))
      for (const home of homes) {
        addLogsDirTo(
          slotDirs,
          resolveAntigravitySessionSlot(userDataPath, record.sessionId, home.path.trim()).slotDir
        )
      }
    }
    const canonical = await probeLogDirs(canonicalDirs, providerSessionId, canonicalDirs[0], signal)
    if (canonical.kind !== 'missing') {
      return canonical
    }
    if (await hasUnreadableCanonicalAntigravityTranscript(canonicalDirs, signal)) {
      return { kind: 'missing' }
    }
    return probeLogDirs(slotDirs, providerSessionId, undefined, signal)
  }
  const logDirs: string[] = []
  if (record.sessionId) {
    addLogsDirTo(logDirs, antigravitySessionSlotDir(userDataPath, record.sessionId))
  }
  for (const home of homes) {
    const trimmed = home.path.trim()
    if (record.sessionId) {
      addLogsDirTo(
        logDirs,
        resolveAntigravitySessionSlot(userDataPath, record.sessionId, trimmed).slotDir
      )
    }
    const primary = isAntigravityAgyOrcaAccountHome(home) ? ANTIGRAVITY_ACP_HOME : AGY_CLI_HOME
    const fallback = primary === ANTIGRAVITY_ACP_HOME ? AGY_CLI_HOME : ANTIGRAVITY_ACP_HOME
    addLogsDirTo(logDirs, join(trimmed, primary))
    addLogsDirTo(logDirs, join(trimmed, fallback))
  }
  return probeLogDirs(logDirs, providerSessionId, logDirs[0], signal)
}
