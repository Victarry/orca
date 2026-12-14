// Host-level Antigravity external storage policy (standard per-chat slots vs Recode-managed store).

import { lstat, readFile, readlink, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

export type AntigravityStoreOwner = 'standard' | 'recode'

export const ORCA_ANTIGRAVITY_STORE_OWNER_ENV = 'ORCA_ANTIGRAVITY_STORE_OWNER'

export const RECODE_COPY_UNSUPPORTED_MESSAGE =
  'Antigravity chat fork/copy is unavailable while Antigravity storage is managed externally by Recode (isolated session slots are disabled).'

export const RECODE_MODEL_DISCOVERY_UNSUPPORTED_MESSAGE =
  'Antigravity lists its models from active chats while storage is managed externally by Recode.'

export const RECODE_ORCA_HOME_UNSUPPORTED_MESSAGE =
  'This chat is pinned to an Orca-owned Antigravity home, which is incompatible with Recode external storage. Start a new chat or set ORCA_ANTIGRAVITY_STORE_OWNER=standard to open it.'

export const RECODE_SLOT_ONLY_CONVERSATION_MESSAGE =
  'This Antigravity conversation exists only in an isolated Orca session slot and cannot be opened in Recode external storage mode. Set ORCA_ANTIGRAVITY_STORE_OWNER=standard to open it or start a new chat.'

const MAX_WRAPPER_SCRIPT_BYTES = 32 * 1024
const RECODE_SYMLINK_BASENAME_RE = /^recode(?:\.exe)?$/i
const RECODE_EXEC_AGY_RE =
  /(?:^|[\s;|&(])(?:exec\s+)?["']?(?:\$\{?recode_bin\}?|(?:[^\s"'`;|&()]*[/\\])?recode(?:\.exe)?)["']?\s+["']?agy(?:["']|\s|$)/im
const AGY_DIR_FLAG_RE = /^--?(?:gemini[-_]dir|app[-_]data[-_]dir)(?:=|$)/

export type AntigravityCanonicalPaths = {
  canonicalGeminiDir: string
  canonicalAppDataDir: string
  canonicalBrainDir: string
}

export type AntigravityStorePolicy = {
  owner: AntigravityStoreOwner
  allowsDirFlags: boolean
  allowsSessionSlots: boolean
  allowsIsolatedProbes: boolean
  allowsForkCopy: boolean
  allowsChatNaming: boolean
  allowsInactiveAccountUsage: boolean
  managesHostAccount: boolean
  paths: AntigravityCanonicalPaths
}

export type AntigravityStoreOwnerFs = {
  lstat: (path: string) => Promise<{ isSymbolicLink(): boolean; isFile(): boolean; size: number }>
  stat: (path: string) => Promise<{ isFile(): boolean; size: number; mode?: number }>
  readlink: (path: string) => Promise<string>
  realpath: (path: string) => Promise<string>
  readFile: (path: string, encoding: 'utf8') => Promise<string>
}

type ResolveExecutableInput = {
  env: NodeJS.ProcessEnv
  homeDir: string
  platform: NodeJS.Platform
  searchPath?: string
}

export type ResolveAntigravityStoreOwnerOptions = {
  /** Host process env (defaults to process.env). Never pass chat/project env here. */
  env?: NodeJS.ProcessEnv
  /** Already-resolved host executable path (`null` means already searched and not found). */
  executablePath?: string | null
  /** Launch PATH searched for `agy` only (never used for OWNER or RECODE_HOME). */
  searchPath?: string
  /** Host user home directory (defaults to host env HOME/USERPROFILE or os.homedir()). */
  homeDir?: string
  platform?: NodeJS.Platform
  resolveExecutablePath?: (input: ResolveExecutableInput) => Promise<string | null>
  fs?: Partial<AntigravityStoreOwnerFs>
}

const DEFAULT_FS: AntigravityStoreOwnerFs = { lstat, stat, readlink, realpath, readFile }

const readEnvCaseInsensitive = (env: NodeJS.ProcessEnv, key: string): string | undefined =>
  env[key] ?? Object.entries(env).find(([name]) => name.toUpperCase() === key.toUpperCase())?.[1]

function defaultHomeDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    const profile =
      readEnvCaseInsensitive(env, 'USERPROFILE') ?? readEnvCaseInsensitive(env, 'HOME')
    if (profile) {
      return profile
    }
    const drive = readEnvCaseInsensitive(env, 'HOMEDRIVE')
    const homePath = readEnvCaseInsensitive(env, 'HOMEPATH')
    return drive && homePath ? `${drive}${homePath}` : homedir()
  }
  return env.HOME || env.USERPROFILE || homedir()
}

/** Reads the host-level override from host process env only (`standard` or `recode`). */
export function readAntigravityStoreOwnerEnv(
  env: NodeJS.ProcessEnv = process.env
): AntigravityStoreOwner | null {
  const raw = env[ORCA_ANTIGRAVITY_STORE_OWNER_ENV]?.trim().toLowerCase()
  return raw === 'standard' || raw === 'recode' ? raw : null
}

export function antigravityCanonicalPaths(
  homeDir: string,
  platform: NodeJS.Platform = process.platform
): AntigravityCanonicalPaths {
  const pathApi = platform === 'win32' ? win32 : posix
  const canonicalGeminiDir = pathApi.join(homeDir, '.gemini')
  const canonicalAppDataDir = pathApi.join(canonicalGeminiDir, 'antigravity-cli')
  return {
    canonicalGeminiDir,
    canonicalAppDataDir,
    canonicalBrainDir: pathApi.join(canonicalAppDataDir, 'brain')
  }
}

export function antigravityStorePolicy(
  owner: AntigravityStoreOwner,
  homeDir: string,
  platform: NodeJS.Platform = process.platform
): AntigravityStorePolicy {
  const standard = owner === 'standard'
  return {
    owner,
    allowsDirFlags: standard,
    allowsSessionSlots: standard,
    allowsIsolatedProbes: standard,
    allowsForkCopy: standard,
    allowsChatNaming: standard,
    allowsInactiveAccountUsage: standard,
    managesHostAccount: standard,
    paths: antigravityCanonicalPaths(homeDir, platform)
  }
}

/** Strict directory containment check immune to sibling prefix-concatenation bypasses. */
export function isPathWithinDirectory(
  candidatePath: string,
  rootPath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const pathApi = platform === 'win32' ? win32 : posix
  const fold = (value: string) =>
    platform === 'win32' || platform === 'darwin' ? value.toLowerCase() : value
  const resolvedRoot = fold(pathApi.resolve(rootPath))
  const resolvedCandidate = fold(pathApi.resolve(candidatePath))
  const rel = pathApi.relative(resolvedRoot, resolvedCandidate)
  return (
    rel === '' || (rel !== '..' && !rel.startsWith(`..${pathApi.sep}`) && !pathApi.isAbsolute(rel))
  )
}

/** Checks small text script contents for Recode `agy` wrapper signatures, ignoring comments. */
export function isRecodeAgyWrapperScript(content: string): boolean {
  if (!content || content.includes('\0')) {
    return false
  }
  const body = content
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim()
      return trimmed.length > 0 && (!trimmed.startsWith('#') || trimmed.startsWith('#!'))
    })
    .join('\n')
  if (RECODE_EXEC_AGY_RE.test(body)) {
    return true
  }
  return (
    /\bRECODE_HOME\b/.test(body) &&
    /\brecode\b/i.test(body) &&
    /(?:^|[\s"',[\](])agy(?:$|[\s"',\]])/m.test(body)
  )
}

async function defaultResolveAgyExecutable(
  input: ResolveExecutableInput,
  fsOps: AntigravityStoreOwnerFs
): Promise<string | null> {
  const { env, homeDir, platform, searchPath } = input
  const pathApi = platform === 'win32' ? win32 : posix
  const delimiter = platform === 'win32' ? ';' : ':'
  const pathValue =
    searchPath ??
    (platform === 'win32' ? (readEnvCaseInsensitive(env, 'PATH') ?? '') : (env.PATH ?? ''))
  const searchDirs = [
    ...new Set([
      ...pathValue
        .split(delimiter)
        .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
        .filter(Boolean),
      pathApi.join(homeDir, '.local', 'bin')
    ])
  ]
  const names = platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy.bat', 'agy'] : ['agy']
  for (const dir of searchDirs) {
    for (const name of names) {
      const candidate = pathApi.join(dir, name)
      const info = await fsOps.stat(candidate).catch(() => null)
      if (
        info?.isFile() &&
        (platform === 'win32' || info.mode === undefined || (info.mode & 0o111) !== 0)
      ) {
        return candidate
      }
    }
  }
  return null
}

async function isGeminiDirInRecodeHarness(
  homeDir: string,
  hostEnv: NodeJS.ProcessEnv,
  fsOps: AntigravityStoreOwnerFs,
  platform: NodeJS.Platform
): Promise<boolean> {
  const pathApi = platform === 'win32' ? win32 : posix
  const recodeHome = hostEnv.RECODE_HOME?.trim() || pathApi.join(homeDir, '.recode')
  const geminiDir = pathApi.join(homeDir, '.gemini')
  const harnessRoot = pathApi.join(recodeHome, 'harnesses', 'agy')
  const [realGemini, realHarness] = await Promise.all([
    fsOps.realpath(geminiDir).catch(() => null),
    fsOps.realpath(harnessRoot).catch(() => null)
  ])
  if (realGemini && realHarness && isPathWithinDirectory(realGemini, realHarness, platform)) {
    return true
  }
  const entry = await fsOps.lstat(geminiDir).catch(() => null)
  const rawTarget = entry?.isSymbolicLink()
    ? await fsOps.readlink(geminiDir).catch(() => null)
    : null
  if (!rawTarget) {
    return false
  }
  const target = pathApi.resolve(homeDir, rawTarget)
  return (
    isPathWithinDirectory(target, pathApi.resolve(harnessRoot), platform) ||
    Boolean(realHarness && isPathWithinDirectory(target, realHarness, platform))
  )
}

async function isRecodeAgyExecutable(
  executablePath: string,
  fsOps: AntigravityStoreOwnerFs,
  platform: NodeJS.Platform
): Promise<boolean> {
  const pathApi = platform === 'win32' ? win32 : posix
  const entry = await fsOps.lstat(executablePath).catch(() => null)
  if (!entry) {
    return false
  }
  if (entry.isFile() && RECODE_SYMLINK_BASENAME_RE.test(pathApi.basename(executablePath))) {
    return true
  }
  if (entry.isSymbolicLink()) {
    const targets = await Promise.all([
      fsOps.realpath(executablePath).catch(() => null),
      fsOps.readlink(executablePath).catch(() => null)
    ])
    if (targets.some((t) => Boolean(t && RECODE_SYMLINK_BASENAME_RE.test(pathApi.basename(t))))) {
      return true
    }
  }
  const info = await fsOps.stat(executablePath).catch(() => null)
  if (!info?.isFile() || info.size <= 0 || info.size > MAX_WRAPPER_SCRIPT_BYTES) {
    return false
  }
  const content = await fsOps.readFile(executablePath, 'utf8').catch(() => null)
  return content !== null && isRecodeAgyWrapperScript(content)
}

export const isRecodeHarnessHome = (
  homeDir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> => isGeminiDirInRecodeHarness(homeDir, env, DEFAULT_FS, platform)

/** Resolves owner tri-state: `unknown` when on a Recode harness but `agy` executable cannot be proven. */
export async function resolveAntigravityStoreOwnerState(
  options: ResolveAntigravityStoreOwnerOptions = {}
): Promise<AntigravityStoreOwner | 'unknown'> {
  const hostEnv = options.env ?? process.env
  const explicit = readAntigravityStoreOwnerEnv(hostEnv)
  if (explicit !== null) {
    return explicit
  }
  const platform = options.platform ?? process.platform
  const homeDir = options.homeDir ?? defaultHomeDir(hostEnv, platform)
  const fsOps: AntigravityStoreOwnerFs = options.fs ? { ...DEFAULT_FS, ...options.fs } : DEFAULT_FS
  if (!(await isGeminiDirInRecodeHarness(homeDir, hostEnv, fsOps, platform))) {
    return 'standard'
  }
  if (options.executablePath === null) {
    return 'unknown'
  }
  const pathApi = platform === 'win32' ? win32 : posix
  const resolvedExecutable =
    options.executablePath && pathApi.isAbsolute(options.executablePath)
      ? options.executablePath
      : await (
          options.resolveExecutablePath ?? ((input) => defaultResolveAgyExecutable(input, fsOps))
        )({ env: hostEnv, homeDir, platform, searchPath: options.searchPath }).catch(() => null)
  if (!resolvedExecutable) {
    return 'unknown'
  }
  return (await isRecodeAgyExecutable(resolvedExecutable, fsOps, platform)) ? 'recode' : 'standard'
}

/** Determines whether this host's Antigravity storage is owned by Orca (`standard`) or Recode. */
export const resolveAntigravityStoreOwner = async (
  options?: ResolveAntigravityStoreOwnerOptions
): Promise<AntigravityStoreOwner> =>
  (await resolveAntigravityStoreOwnerState(options)) === 'recode' ? 'recode' : 'standard'

export const isRecodeAntigravityHost = async (
  options?: ResolveAntigravityStoreOwnerOptions
): Promise<boolean> => (await resolveAntigravityStoreOwner(options)) === 'recode'

/** Defensively strips `--gemini-dir` / `--app-data-dir` (and Go spelling variants) from args. */
export function stripAntigravityDirFlags(args: readonly string[]): string[] {
  const kept: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!
    if (token === '--') {
      kept.push(...args.slice(index))
      break
    }
    if (AGY_DIR_FLAG_RE.test(token)) {
      if (!token.includes('=') && index + 1 < args.length) {
        index += 1
      }
      continue
    }
    kept.push(token)
  }
  return kept
}
