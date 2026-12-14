// Distinguishes definitively absent canonical Antigravity transcripts from broken/unreadable paths.

import { lstat, readdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { isAntigravityChunkFileName } from '../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { antigravityCanonicalPaths } from './antigravity-external-store'
import { resolveAntigravitySessionSlot } from './antigravity-session-store'

type DirectoryProbeState = 'directory' | 'absent' | 'unreadable'

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined
}

async function inspectExistingEntry(
  candidatePath: string,
  signal: AbortSignal
): Promise<'directory' | 'unreadable' | 'missing'> {
  signal.throwIfAborted()
  try {
    const entry = await waitForPromiseWithSignal(lstat(candidatePath), signal)
    if (entry.isSymbolicLink()) {
      const target = await waitForPromiseWithSignal(stat(candidatePath), signal).catch(() => null)
      return target?.isDirectory() ? 'directory' : 'unreadable'
    }
    return entry.isDirectory() ? 'directory' : 'unreadable'
  } catch (error) {
    const code = errorCode(error)
    return code === 'ENOENT' ? 'missing' : code === 'ENOTDIR' ? 'missing' : 'unreadable'
  }
}

/**
 * Classifies a candidate directory without conflating broken symlinks (`ENOENT` on `stat`)
 * or non-directory files (`ENOTDIR` on child `lstat`/`readdir`) with definitive absence.
 */
async function inspectDirectoryPath(
  dirPath: string,
  stopAtAncestor: string,
  signal: AbortSignal
): Promise<DirectoryProbeState> {
  signal.throwIfAborted()
  try {
    const info = await waitForPromiseWithSignal(stat(dirPath), signal)
    return info.isDirectory() ? 'directory' : 'unreadable'
  } catch (error) {
    const code = errorCode(error)
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      return 'unreadable'
    }
  }
  // `stat` returned ENOENT/ENOTDIR: check whether `dirPath` itself exists as a broken symlink/file.
  signal.throwIfAborted()
  try {
    await waitForPromiseWithSignal(lstat(dirPath), signal)
    return 'unreadable'
  } catch (error) {
    const code = errorCode(error)
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      return 'unreadable'
    }
  }
  // Walk ancestors up to `stopAtAncestor` so broken directory symlinks or regular files are caught.
  let current = dirname(dirPath)
  while (true) {
    const state = await inspectExistingEntry(current, signal)
    if (state === 'unreadable') {
      return 'unreadable'
    }
    if (state === 'directory') {
      return 'absent'
    }
    const parent = dirname(current)
    if (current === stopAtAncestor || parent === current) {
      return 'absent'
    }
    current = parent
  }
}

/** True when canonical transcript dirs contain an unreadable/broken candidate (not definitively absent). */
export async function hasUnreadableCanonicalAntigravityTranscript(
  canonicalDirs: readonly string[],
  signal: AbortSignal
): Promise<boolean> {
  for (const logs of canonicalDirs) {
    // `logs` is `<accountRoot>/<appDataFolder>/brain/<providerSessionId>/.system_generated/logs`.
    const appDataDir = dirname(dirname(dirname(dirname(logs))))
    const accountRoot = dirname(appDataDir)
    const logsState = await inspectDirectoryPath(logs, accountRoot, signal)
    if (logsState === 'unreadable') {
      return true
    }
    if (logsState === 'absent') {
      continue
    }
    for (const fileName of ['transcript_full.jsonl', 'transcript.jsonl']) {
      signal.throwIfAborted()
      try {
        await waitForPromiseWithSignal(lstat(join(logs, fileName)), signal)
        return true
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') {
          return true
        }
      }
    }
    const chunksRoot = join(logs, 'chunks')
    const chunksRootState = await inspectDirectoryPath(chunksRoot, logs, signal)
    if (chunksRootState === 'unreadable') {
      return true
    }
    if (chunksRootState === 'absent') {
      continue
    }
    for (const chunkFolder of ['transcript_full', 'transcript']) {
      const chunkDir = join(chunksRoot, chunkFolder)
      const chunkState = await inspectDirectoryPath(chunkDir, chunksRoot, signal)
      if (chunkState === 'unreadable') {
        return true
      }
      if (chunkState === 'absent') {
        continue
      }
      signal.throwIfAborted()
      try {
        const entries = await waitForPromiseWithSignal(
          readdir(chunkDir, { withFileTypes: true }),
          signal
        )
        if (entries.some((entry) => isAntigravityChunkFileName(entry.name))) {
          return true
        }
      } catch {
        return true
      }
    }
  }
  return false
}

/** Read-only check: true when a resumed conversation exists only in an Orca per-chat slot. */
export async function isSlotOnlyAntigravityConversation(input: {
  dataDirectory: string
  sessionId: string
  homeDir: string
  resumeNativeId: string
}): Promise<boolean> {
  if (!isSafeAntigravityConversationId(input.resumeNativeId)) {
    return false
  }
  const { canonicalGeminiDir, canonicalAppDataDir } = antigravityCanonicalPaths(input.homeDir)
  const { slotDir } = resolveAntigravitySessionSlot(
    input.dataDirectory,
    input.sessionId,
    canonicalGeminiDir
  )
  const dbName = `${input.resumeNativeId}.db`
  const [slotDb, slotMigrating, canonicalDb] = await Promise.all([
    lstat(join(slotDir, 'conversations', dbName))
      .then((entry) => entry.isFile())
      .catch(() => false),
    lstat(join(slotDir, 'conversations', `${dbName}.migrating`))
      .then(() => true)
      .catch(() => false),
    lstat(join(canonicalAppDataDir, 'conversations', dbName))
      .then((entry) => entry.isFile())
      .catch(() => false)
  ])
  return slotDb && !slotMigrating && !canonicalDb
}
