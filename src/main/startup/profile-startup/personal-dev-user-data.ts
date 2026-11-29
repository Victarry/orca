import { join, resolve } from 'node:path'
import {
  DEFAULT_ORCA_USER_DATA_DIR_NAME,
  isPackagedPersonalDevApp,
  PERSONAL_DEV_USER_DATA_DIR_NAME
} from '../../../shared/app-lifecycle/identity/personal-dev-identity'
import { readRuntimeSourceStamp } from '../../../shared/remote-runtime/host-catalog/runtime-source-env'

export const PERSONAL_DEV_USER_DATA_PATH_ENV = 'ORCA_PERSONAL_DEV_USER_DATA_PATH'

const INHERITED_PARENT_ORCA_ENV_KEYS = [
  'ORCA_AGENT_SESSION_ID',
  'ORCA_CLI_COMMAND',
  'ORCA_CLI_BIN_DIR',
  'ORCA_TERMINAL_HANDLE',
  'ORCA_PANE_KEY',
  'ORCA_TAB_ID',
  'ORCA_WORKSPACE_ID',
  'ORCA_WORKTREE_ID',
  'ORCA_RUNTIME_SOURCE_ID'
] as const

export type PersonalDevUserDataOptions = {
  isPackaged: boolean
  appName?: string | null
  appVersion?: string | null
  execPath?: string | null
  appDataPath: string
  argv?: readonly string[]
  hasUserDataDirSwitch?: boolean
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
}

function areSameUserDataPath(left: string, right: string, platform: NodeJS.Platform): boolean {
  const normalizedLeft = resolve(left)
  const normalizedRight = resolve(right)
  return platform === 'win32' || platform === 'darwin'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight
}

export function hasExplicitUserDataDirArg(
  argv: readonly string[],
  hasUserDataDirSwitch = false
): boolean {
  if (hasUserDataDirSwitch) {
    return true
  }
  return argv.some((arg) => arg === '--user-data-dir' || arg.startsWith('--user-data-dir='))
}

function isDefaultProdUserDataPath(
  candidatePath: string,
  appDataPath: string,
  platform: NodeJS.Platform
): boolean {
  return areSameUserDataPath(
    candidatePath,
    join(appDataPath, DEFAULT_ORCA_USER_DATA_DIR_NAME),
    platform
  )
}

function isInheritedRuntimeSourceProfilePath(
  candidatePath: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): boolean {
  const stamp = readRuntimeSourceStamp(env)
  if (!stamp?.profilePath) {
    return false
  }
  return areSameUserDataPath(candidatePath, stamp.profilePath, platform)
}

function hasInheritedParentOrcaSessionEnv(
  env: NodeJS.ProcessEnv,
  currentAppVersion?: string | null
): boolean {
  if (env.TERM_PROGRAM?.trim() === 'Orca') {
    return true
  }
  for (const key of INHERITED_PARENT_ORCA_ENV_KEYS) {
    if (env[key]?.trim()) {
      return true
    }
  }
  const envAppVersion = env.ORCA_APP_VERSION?.trim()
  if (envAppVersion) {
    const normalizedCurrentVersion = currentAppVersion?.trim()
    if (!normalizedCurrentVersion || envAppVersion !== normalizedCurrentVersion) {
      return true
    }
  }
  return false
}

/**
 * Resolve isolated userData for packaged `Orca Plane Dev.app` builds so double-clicking runs
 * side-by-side with `/Applications/Orca.app` without sharing locks, runtime sockets, or bots.
 */
export function resolvePersonalDevUserDataPath(options: PersonalDevUserDataOptions): string | null {
  if (
    !isPackagedPersonalDevApp({
      isPackaged: options.isPackaged,
      appName: options.appName,
      execPath: options.execPath
    })
  ) {
    return null
  }
  const argv = options.argv ?? []
  if (hasExplicitUserDataDirArg(argv, options.hasUserDataDirSwitch)) {
    return null
  }
  const env = options.env ?? {}
  const explicitPersonalDevPath = env[PERSONAL_DEV_USER_DATA_PATH_ENV]?.trim()
  if (explicitPersonalDevPath) {
    return resolve(explicitPersonalDevPath)
  }
  const platform = options.platform ?? process.platform
  const envUserDataPath = env.ORCA_USER_DATA_PATH?.trim()
  if (
    envUserDataPath &&
    !isDefaultProdUserDataPath(envUserDataPath, options.appDataPath, platform) &&
    !isInheritedRuntimeSourceProfilePath(envUserDataPath, env, platform) &&
    !hasInheritedParentOrcaSessionEnv(env, options.appVersion)
  ) {
    return resolve(envUserDataPath)
  }
  return join(options.appDataPath, PERSONAL_DEV_USER_DATA_DIR_NAME)
}

export function applyPersonalDevUserDataPath(appLike: {
  isPackaged: boolean
  getName?: () => string
  getVersion?: () => string
  getPath: (name: 'appData') => string
  setPath: (name: 'userData', path: string) => void
  commandLine: { hasSwitch: (name: string) => boolean }
}): void {
  const targetPath = resolvePersonalDevUserDataPath({
    isPackaged: appLike.isPackaged,
    appName: typeof appLike.getName === 'function' ? appLike.getName() : null,
    appVersion: typeof appLike.getVersion === 'function' ? appLike.getVersion() : null,
    execPath: process.execPath,
    appDataPath: appLike.getPath('appData'),
    argv: process.argv,
    hasUserDataDirSwitch: appLike.commandLine.hasSwitch('user-data-dir'),
    env: process.env
  })
  if (targetPath) {
    appLike.setPath('userData', targetPath)
  }
}
