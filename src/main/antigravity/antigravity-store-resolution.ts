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
  expandLeadingTilde,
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
  const effectiveHome = parsed.homeOverride
    ? expandLeadingTilde(parsed.homeOverride, options?.homeDir, platform)
    : options?.homeDir
  if (effectiveHome === null) {
    return undefined
  }
  const expandedProgram = expandLeadingTilde(parsed.program, effectiveHome, platform)
  if (expandedProgram === null) {
    return undefined
  }
  if (pathApi.isAbsolute(expandedProgram)) {
    return expandedProgram
  }
  const effectiveSearchPath = parsed.pathOverride ?? options?.searchPath
  const fallbackBinDir =
    parsed.pathOverride === undefined && effectiveHome
      ? pathApi.join(effectiveHome, '.local', 'bin')
      : undefined
  if (
    parsed.pathOverride !== undefined ||
    (RECODE_BASENAME_RE.test(pathApi.basename(expandedProgram)) && parsed.args[0] === 'agy')
  ) {
    const lookup = await findExecutableInSearchPath(
      expandedProgram,
      effectiveSearchPath,
      fallbackBinDir,
      platform,
      { homeDir: effectiveHome, strictEmptySegment: parsed.pathOverride !== undefined }
    )
    return lookup.kind === 'found' ? lookup.path : undefined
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
  const baseHomeDir = antigravityUserHome(input.env)
  let homeDir = baseHomeDir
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
      const isRecodeHome = async () =>
        (await isRecodeHarnessHome(homeDir, process.env, platform)) ||
        (homeDir !== baseHomeDir && (await isRecodeHarnessHome(baseHomeDir, process.env, platform)))
      if (parsed.homeOverride) {
        const expandedHome = expandLeadingTilde(parsed.homeOverride, baseHomeDir, platform)
        if (expandedHome === null || !pathApi.isAbsolute(expandedHome)) {
          return isRecodeHome()
        }
        homeDir = expandedHome
      }
      if (parsed.unparsed || !parsed.program) {
        return isRecodeHome()
      }
      const expandedProgram = expandLeadingTilde(parsed.program, homeDir, platform)
      if (expandedProgram === null) {
        return isRecodeHome()
      }
      if (pathApi.isAbsolute(expandedProgram)) {
        executablePath = expandedProgram
      } else {
        if (parsed.pathOverride !== undefined) {
          searchPath = parsed.pathOverride
        }
        const fallbackBinDir =
          parsed.pathOverride === undefined ? pathApi.join(homeDir, '.local', 'bin') : undefined
        const lookup = await findExecutableInSearchPath(
          expandedProgram,
          searchPath,
          fallbackBinDir,
          platform,
          { homeDir, strictEmptySegment: parsed.pathOverride !== undefined }
        )
        if (
          lookup.kind === 'ambiguous' ||
          (lookup.kind === 'not-found' && parsed.pathOverride !== undefined)
        ) {
          return isRecodeHome()
        }
        executablePath = lookup.kind === 'found' ? lookup.path : undefined
      }
    }
  }
  if (homeDir !== baseHomeDir && (await isRecodeHarnessHome(baseHomeDir, process.env, platform))) {
    return true
  }
  return isRecodeAntigravityHost({ executablePath, homeDir, searchPath, platform })
}
