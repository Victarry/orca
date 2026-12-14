// Parses terminal Antigravity command lines (quotes, env/PATH/HOME assignments, shell wrappers).

import { stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { tokenizeCommandLine } from '../../shared/agent-status/process/agent-command-line-entrypoint'

const ENV_ASSIGNMENT_RE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/
const ENV_COMMAND_RE = /^env(?:\.exe)?$/i
const SHELL_INTERPRETER_RE =
  /^(?:sh|bash|zsh|dash|fish|ksh|csh|tcsh|pwsh|powershell|cmd)(?:\.exe)?$/i
const SHELL_META_RE = /[;&|`]|[$][({A-Za-z_]/
const ENV_UNSET_FLAGS = new Set(['-u', '--unset'])
const ENV_CHDIR_FLAGS = new Set(['-C', '--chdir'])
const ENV_SPLIT_FLAGS = new Set(['-S', '--split-string'])

export type ParsedTerminalCommand = {
  program?: string
  args: readonly string[]
  pathOverride?: string
  homeOverride?: string
  unparsed: boolean
}

function isPathEnvName(name: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? name.toUpperCase() === 'PATH' : name === 'PATH'
}

function isHomeEnvName(name: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32'
    ? name.toUpperCase() === 'USERPROFILE' || name.toUpperCase() === 'HOME'
    : name === 'HOME'
}

export function hasUnsupportedShellSyntax(commandLine: string): boolean {
  let quote: '"' | "'" | null = null
  let escaped = false
  for (let index = 0; index < commandLine.length; index += 1) {
    const char = commandLine[index]!
    if (escaped) {
      escaped = false
      continue
    }
    if (char === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if ((char === '"' || char === "'") && quote === null) {
      quote = char
      continue
    }
    if (quote === char) {
      quote = null
      continue
    }
    if (quote !== "'" && (char === '`' || (char === '$' && commandLine[index + 1] === '('))) {
      return true
    }
    if (
      quote === null &&
      (char === ';' || char === '&' || char === '|' || char === '<' || char === '>')
    ) {
      return true
    }
  }
  return quote !== null || escaped
}

export function parseTerminalCommandLine(
  commandLine: string,
  platform: NodeJS.Platform
): ParsedTerminalCommand {
  if (hasUnsupportedShellSyntax(commandLine)) {
    return { args: [], unparsed: true }
  }
  const tokens = tokenizeCommandLine(commandLine)
  const pathApi = platform === 'win32' ? win32 : posix
  let index = 0
  let pathOverride: string | undefined
  let homeOverride: string | undefined
  let pathCleared = false
  let unparsed = false

  const applyAssignment = (token: string): boolean => {
    const match = ENV_ASSIGNMENT_RE.exec(token)
    if (!match) {
      return false
    }
    const [, name, value] = match
    if (isPathEnvName(name!, platform)) {
      if (SHELL_META_RE.test(value!)) {
        unparsed = true
      } else {
        pathOverride = value
        pathCleared = false
      }
    } else if (isHomeEnvName(name!, platform)) {
      if (SHELL_META_RE.test(value!)) {
        unparsed = true
      } else {
        homeOverride = value
      }
    }
    return true
  }

  while (index < tokens.length) {
    const token = tokens[index]!
    if (applyAssignment(token)) {
      index += 1
      continue
    }
    if (token === 'exec' || token === 'command') {
      index += 1
      if (tokens[index] === '--') {
        index += 1
      }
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
        if (arg === '-' || arg === '-i' || arg === '--ignore-environment') {
          pathOverride = undefined
          pathCleared = true
          index += 1
          continue
        }
        if (ENV_SPLIT_FLAGS.has(arg) || arg.startsWith('-S') || arg.startsWith('--split-string=')) {
          return { args: [], unparsed: true }
        }
        if (ENV_UNSET_FLAGS.has(arg)) {
          const name = tokens[index + 1]
          if (!name) {
            return { args: [], unparsed: true }
          }
          if (isPathEnvName(name, platform)) {
            pathOverride = undefined
            pathCleared = true
          }
          index += 2
          continue
        }
        if (arg.startsWith('--unset=')) {
          if (isPathEnvName(arg.slice('--unset='.length), platform)) {
            pathOverride = undefined
            pathCleared = true
          }
          index += 1
          continue
        }
        if (ENV_CHDIR_FLAGS.has(arg)) {
          index += 2
          continue
        }
        if (arg.startsWith('-')) {
          index += 1
          continue
        }
        if (applyAssignment(arg)) {
          index += 1
          continue
        }
        break
      }
      continue
    }
    break
  }

  const program = tokens[index]
  const args = tokens.slice(index + 1)
  if (!program) {
    return { args: [], unparsed: true }
  }
  const base = pathApi.basename(program)
  const isTildeHomeProgram = platform !== 'win32' && program.startsWith('~/')
  if (
    SHELL_INTERPRETER_RE.test(base) ||
    SHELL_META_RE.test(program) ||
    (pathCleared &&
      pathOverride === undefined &&
      !pathApi.isAbsolute(program) &&
      !isTildeHomeProgram) ||
    (!pathApi.isAbsolute(program) &&
      !isTildeHomeProgram &&
      (program.includes('/') || program.includes('\\')))
  ) {
    return { program, args, pathOverride, homeOverride, unparsed: true }
  }
  return { program, args, pathOverride, homeOverride, unparsed }
}

/** Expands leading `~` / `~/` using `homeDir`; returns `null` when a tilde prefix cannot be resolved statically. */
export function expandLeadingTilde(
  value: string,
  homeDir: string | undefined,
  platform: NodeJS.Platform
): string | null {
  if (platform === 'win32' || !value.startsWith('~')) {
    return value
  }
  if (!homeDir || !posix.isAbsolute(homeDir)) {
    return null
  }
  if (value === '~') {
    return homeDir
  }
  if (value.startsWith('~/')) {
    return posix.join(homeDir, value.slice(2))
  }
  return null
}

export type SearchPathLookupResult =
  | { kind: 'found'; path: string }
  | { kind: 'ambiguous' }
  | { kind: 'not-found' }

export async function findExecutableInSearchPath(
  program: string,
  searchPath: string | undefined,
  extraDir: string | undefined,
  platform: NodeJS.Platform,
  options?: { homeDir?: string; strictEmptySegment?: boolean }
): Promise<SearchPathLookupResult> {
  const pathApi = platform === 'win32' ? win32 : posix
  const delimiter = platform === 'win32' ? ';' : ':'
  const names =
    platform === 'win32' && !/\.[A-Za-z0-9]+$/.test(program)
      ? [`${program}.exe`, `${program}.cmd`, `${program}.bat`, program]
      : [program]
  const seen = new Set<string>()
  const probeDir = async (dir: string): Promise<string | undefined> => {
    if (seen.has(dir)) {
      return undefined
    }
    seen.add(dir)
    for (const name of names) {
      const candidate = pathApi.join(dir, name)
      const info = await stat(candidate).catch(() => null)
      if (info?.isFile() && (platform === 'win32' || (info.mode & 0o111) !== 0)) {
        return candidate
      }
    }
    return undefined
  }

  const rawEntries = searchPath === undefined ? [] : searchPath.split(delimiter)
  for (const raw of rawEntries) {
    const cleaned = raw.trim().replace(/^"(.*)"$/, '$1')
    if (!cleaned) {
      if (options?.strictEmptySegment && platform !== 'win32') {
        return { kind: 'ambiguous' }
      }
      continue
    }
    const expanded = expandLeadingTilde(cleaned, options?.homeDir, platform)
    if (expanded === null || !pathApi.isAbsolute(expanded)) {
      return { kind: 'ambiguous' }
    }
    const found = await probeDir(expanded)
    if (found) {
      return { kind: 'found', path: found }
    }
  }
  if (extraDir) {
    const found = await probeDir(extraDir)
    if (found) {
      return { kind: 'found', path: found }
    }
  }
  return { kind: 'not-found' }
}
