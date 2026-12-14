// Shared Antigravity terminal command extraction and external-account guard helpers.

import { stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import {
  hasUnreadableCanonicalAntigravityTranscript,
  isSlotOnlyAntigravityConversation
} from './antigravity-canonical-transcript-guard'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import {
  isRecodeAntigravityHost,
  isRecodeHarnessHome,
  readAntigravityStoreOwnerEnv,
  type AntigravityStoreOwner
} from './antigravity-external-store'
import {
  findExecutableInSearchPath,
  parseTerminalCommandLine
} from './antigravity-terminal-command-parse'

export { hasUnreadableCanonicalAntigravityTranscript, isSlotOnlyAntigravityConversation }

export const RECODE_ACCOUNT_MANAGED_LABEL = 'Account managed by Recode'

export const RECODE_ACCOUNT_MANAGED_MESSAGE =
  'Antigravity accounts and credentials are managed externally by Recode. Manage sign-in through Recode instead of Orca.'

const RECODE_BASENAME_RE = /^recode(?:\.exe)?$/i

export async function assertAntigravityAccountMutable(
  isExternallyManaged: () => Promise<boolean>,
  onBlocked?: () => Error
): Promise<void> {
  if (await isExternallyManaged()) {
    throw onBlocked ? onBlocked() : new Error(RECODE_ACCOUNT_MANAGED_MESSAGE)
  }
}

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
  if (pathApi.isAbsolute(trimmed)) {
    const direct = await stat(trimmed).catch(() => null)
    if (direct?.isFile()) {
      return trimmed
    }
  }
  const parsed = parseTerminalCommandLine(trimmed, platform)
  if (parsed.unparsed || !parsed.program) {
    return undefined
  }
  if (pathApi.isAbsolute(parsed.program)) {
    return parsed.program
  }
  const effectiveSearchPath = parsed.pathOverride ?? options?.searchPath
  const fallbackBinDir =
    parsed.pathOverride === undefined && options?.homeDir
      ? pathApi.join(options.homeDir, '.local', 'bin')
      : undefined
  if (
    parsed.pathOverride !== undefined ||
    (RECODE_BASENAME_RE.test(pathApi.basename(parsed.program)) && parsed.args[0] === 'agy')
  ) {
    return findExecutableInSearchPath(parsed.program, effectiveSearchPath, fallbackBinDir, platform)
  }
  return undefined
}

/** Classifies a terminal or direct Antigravity launch against its command line and effective PATH. */
export async function isRecodeAntigravityCommandLaunch(input: {
  env: Readonly<Record<string, string | undefined>>
  command?: string
  executablePath?: string | null
  resolvedOwner?: AntigravityStoreOwner
  platform?: NodeJS.Platform
}): Promise<boolean> {
  if (input.resolvedOwner !== undefined) {
    return input.resolvedOwner === 'recode'
  }
  const explicit = readAntigravityStoreOwnerEnv(process.env)
  if (explicit !== null) {
    return explicit === 'recode'
  }
  const platform = input.platform ?? process.platform
  const pathApi = platform === 'win32' ? win32 : posix
  let homeDir = antigravityUserHome(input.env)
  let searchPath = readPathEnv(input.env, platform)
  let executablePath = input.executablePath

  if (executablePath === undefined && input.command?.trim()) {
    const trimmed = input.command.trim()
    const directFile =
      pathApi.isAbsolute(trimmed) && (await stat(trimmed).catch(() => null))?.isFile()
    if (directFile) {
      executablePath = trimmed
    } else {
      const parsed = parseTerminalCommandLine(trimmed, platform)
      if (parsed.homeOverride) {
        homeDir = parsed.homeOverride
      }
      if (parsed.unparsed || !parsed.program) {
        return isRecodeHarnessHome(homeDir, process.env, platform)
      }
      if (pathApi.isAbsolute(parsed.program)) {
        executablePath = parsed.program
      } else {
        if (parsed.pathOverride !== undefined) {
          searchPath = parsed.pathOverride
        }
        const fallbackBinDir =
          parsed.pathOverride === undefined ? pathApi.join(homeDir, '.local', 'bin') : undefined
        const resolved = await findExecutableInSearchPath(
          parsed.program,
          searchPath,
          fallbackBinDir,
          platform
        )
        if (!resolved && parsed.pathOverride !== undefined) {
          // Explicit PATH override failed to resolve the binary; fail closed on Recode hosts.
          return isRecodeHarnessHome(homeDir, process.env, platform)
        }
        executablePath = resolved
      }
    }
  }
  return isRecodeAntigravityHost({ executablePath, homeDir, searchPath, platform })
}
