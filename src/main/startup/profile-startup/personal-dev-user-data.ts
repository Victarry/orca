import { join, resolve } from 'node:path'
import {
  isPackagedPersonalDevApp,
  PERSONAL_DEV_USER_DATA_DIR_NAME
} from '../../../shared/app-lifecycle/identity/personal-dev-identity'
import { readRuntimeSourceStamp } from '../../../shared/remote-runtime/host-catalog/runtime-source-env'

export type PersonalDevUserDataOptions = {
  isPackaged: boolean
  appName?: string | null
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
  return platform === 'win32'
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
  const platform = options.platform ?? process.platform
  const envUserDataPath = env.ORCA_USER_DATA_PATH?.trim()
  if (envUserDataPath && !isInheritedRuntimeSourceProfilePath(envUserDataPath, env, platform)) {
    return resolve(envUserDataPath)
  }
  return join(options.appDataPath, PERSONAL_DEV_USER_DATA_DIR_NAME)
}

export function applyPersonalDevUserDataPath(appLike: {
  isPackaged: boolean
  getName?: () => string
  getPath: (name: 'appData') => string
  setPath: (name: 'userData', path: string) => void
  commandLine: { hasSwitch: (name: string) => boolean }
}): void {
  const targetPath = resolvePersonalDevUserDataPath({
    isPackaged: appLike.isPackaged,
    appName: typeof appLike.getName === 'function' ? appLike.getName() : null,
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
