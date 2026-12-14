// Shared Antigravity executable extraction and external-account management helpers.

import { lstat, readdir, stat } from 'node:fs/promises'
import { join, posix, win32 } from 'node:path'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { tokenizeCommandLine } from '../../shared/agent-status/process/agent-command-line-entrypoint'
import { isAntigravityChunkFileName } from '../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import { isSafeAntigravityConversationId } from './antigravity-brain-paths'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import {
  antigravityCanonicalPaths,
  isRecodeAntigravityHost,
  type AntigravityStoreOwner
} from './antigravity-external-store'
import { resolveAntigravitySessionSlot } from './antigravity-session-store'

export const RECODE_ACCOUNT_MANAGED_LABEL = 'Account managed by Recode'

export const RECODE_ACCOUNT_MANAGED_MESSAGE =
  'Antigravity accounts and credentials are managed externally by Recode. Manage sign-in through Recode instead of Orca.'

export async function assertAntigravityAccountMutable(
  isExternallyManaged: () => Promise<boolean>,
  onBlocked?: () => Error
): Promise<void> {
  if (await isExternallyManaged()) {
    throw onBlocked ? onBlocked() : new Error(RECODE_ACCOUNT_MANAGED_MESSAGE)
  }
}

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/
const ENV_COMMAND_RE = /^env(?:\.exe)?$/i
const RECODE_BASENAME_RE = /^recode(?:\.exe)?$/i
const ENV_VALUE_FLAGS = new Set(['-u', '-C', '--unset', '--chdir'])

export function readPathEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  if (!env) {
    return undefined
  }
  if (platform !== 'win32') {
    return env.PATH
  }
  if (env.PATH !== undefined) {
    return env.PATH
  }
  if (env.Path !== undefined) {
    return env.Path
  }
  return Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1]
}

function skipLeadingShellWrappers(tokens: readonly string[], platform: NodeJS.Platform): number {
  const pathApi = platform === 'win32' ? win32 : posix
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]!
    if (ENV_ASSIGNMENT_RE.test(token) || token === 'exec' || token === 'command') {
      index += 1
      continue
    }
    if (ENV_COMMAND_RE.test(pathApi.basename(token))) {
      index += 1
      while (index < tokens.length) {
        const arg = tokens[index]!
        if (arg === '--') {
          index += 1
          break
        }
        if (ENV_ASSIGNMENT_RE.test(arg)) {
          index += 1
          continue
        }
        if (ENV_VALUE_FLAGS.has(arg)) {
          index += 2
          continue
        }
        if (arg.startsWith('-')) {
          index += 1
          continue
        }
        break
      }
      continue
    }
    break
  }
  return index
}

async function findExecutableInSearchPath(
  program: string,
  searchPath: string | undefined,
  homeDir: string | undefined,
  platform: NodeJS.Platform
): Promise<string | undefined> {
  const pathApi = platform === 'win32' ? win32 : posix
  const delimiter = platform === 'win32' ? ';' : ':'
  const dirs = [
    ...new Set([
      ...(searchPath ?? '')
        .split(delimiter)
        .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
        .filter(Boolean),
      ...(homeDir ? [pathApi.join(homeDir, '.local', 'bin')] : [])
    ])
  ]
  const names =
    platform === 'win32' && !/\.[A-Za-z0-9]+$/.test(program)
      ? [`${program}.exe`, `${program}.cmd`, `${program}.bat`, program]
      : [program]
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = pathApi.join(dir, name)
      const info = await stat(candidate).catch(() => null)
      if (info?.isFile() && (platform === 'win32' || (info.mode & 0o111) !== 0)) {
        return candidate
      }
    }
  }
  return undefined
}

/** Extracts the executable file path from a terminal command line without stat'ing flags as paths. */
export async function resolveAntigravityCommandExecutable(
  commandLine: string | undefined,
  options?: {
    searchPath?: string
    homeDir?: string
    platform?: NodeJS.Platform
  }
): Promise<string | undefined> {
  const trimmed = commandLine?.trim()
  if (!trimmed) {
    return undefined
  }
  const platform = options?.platform ?? process.platform
  const pathApi = platform === 'win32' ? win32 : posix
  // Preserve unquoted absolute paths that contain spaces when they point directly to an existing file.
  if (pathApi.isAbsolute(trimmed)) {
    const direct = await stat(trimmed).catch(() => null)
    if (direct?.isFile()) {
      return trimmed
    }
  }
  const tokens = tokenizeCommandLine(trimmed)
  const start = skipLeadingShellWrappers(tokens, platform)
  const program = tokens[start]
  if (!program) {
    return undefined
  }
  if (pathApi.isAbsolute(program)) {
    return program
  }
  if (RECODE_BASENAME_RE.test(pathApi.basename(program)) && tokens[start + 1] === 'agy') {
    return findExecutableInSearchPath(program, options?.searchPath, options?.homeDir, platform)
  }
  return undefined
}

/** Classifies a terminal or direct Antigravity launch against its command line and launch PATH. */
export async function isRecodeAntigravityCommandLaunch(input: {
  env: Readonly<Record<string, string | undefined>>
  command?: string
  executablePath?: string | null
  resolvedOwner?: AntigravityStoreOwner
}): Promise<boolean> {
  if (input.resolvedOwner !== undefined) {
    return input.resolvedOwner === 'recode'
  }
  const homeDir = antigravityUserHome(input.env)
  const searchPath = readPathEnv(input.env)
  const executablePath =
    input.executablePath !== undefined
      ? input.executablePath
      : await resolveAntigravityCommandExecutable(input.command, { searchPath, homeDir })
  return isRecodeAntigravityHost({ executablePath, homeDir, searchPath })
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

function isMissingPathError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

/** True when canonical transcript dirs contain an unreadable/unsafe candidate (not definitively absent). */
export async function hasUnreadableCanonicalAntigravityTranscript(
  canonicalDirs: readonly string[],
  signal: AbortSignal
): Promise<boolean> {
  for (const logs of canonicalDirs) {
    signal.throwIfAborted()
    try {
      const info = await waitForPromiseWithSignal(stat(logs), signal)
      if (!info.isDirectory()) {
        return true
      }
    } catch (error) {
      if (isMissingPathError(error)) {
        continue
      }
      return true
    }
    for (const fileName of ['transcript_full.jsonl', 'transcript.jsonl']) {
      signal.throwIfAborted()
      try {
        await waitForPromiseWithSignal(lstat(join(logs, fileName)), signal)
        return true
      } catch (error) {
        if (!isMissingPathError(error)) {
          return true
        }
      }
    }
    for (const chunkFolder of ['transcript_full', 'transcript']) {
      signal.throwIfAborted()
      try {
        const entries = await waitForPromiseWithSignal(
          readdir(join(logs, 'chunks', chunkFolder), { withFileTypes: true }),
          signal
        )
        if (entries.some((entry) => isAntigravityChunkFileName(entry.name))) {
          return true
        }
      } catch (error) {
        if (!isMissingPathError(error)) {
          return true
        }
      }
    }
  }
  return false
}
