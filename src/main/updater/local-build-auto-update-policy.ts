import { app } from 'electron'
import { isPackagedPersonalDevApp } from '../../shared/app-lifecycle/identity/personal-dev-identity'

export const ENABLE_LOCAL_AUTO_UPDATE_ENV = 'ORCA_ENABLE_LOCAL_AUTO_UPDATE'

export type LocalBuildAutoUpdateContext = {
  version: string
  isPackaged?: boolean
  appName?: string | null
  execPath?: string | null
  env?: NodeJS.ProcessEnv
}

/** True for self-built local versions like `1.4.273-local.1795...` or `1.4.273-rc.1.local.1795...`. */
export function isLocalBuildVersion(version: string | null | undefined): boolean {
  if (!version) {
    return false
  }
  const normalized = version.trim().replace(/^v/i, '')
  const withoutBuild = normalized.split('+', 1)[0] ?? ''
  const dashIndex = withoutBuild.indexOf('-')
  if (dashIndex === -1) {
    return false
  }
  const prerelease = withoutBuild.slice(dashIndex + 1)
  return prerelease.split('.').some((identifier) => identifier.trim().toLowerCase() === 'local')
}

export function isLocalAutoUpdateExplicitlyEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[ENABLE_LOCAL_AUTO_UPDATE_ENV]?.trim() === '1'
}

/** Disable official auto-updates on local self-built binaries unless explicitly opted in for testing. */
export function shouldDisableLocalBuildAutoUpdate(context: LocalBuildAutoUpdateContext): boolean {
  if (isLocalAutoUpdateExplicitlyEnabled(context.env)) {
    return false
  }
  if (isLocalBuildVersion(context.version)) {
    return true
  }
  return isPackagedPersonalDevApp({
    isPackaged: context.isPackaged ?? false,
    appName: context.appName,
    execPath: context.execPath
  })
}

export function isCurrentBuildAutoUpdateDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const appName = typeof app.getName === 'function' ? app.getName() : null
  return shouldDisableLocalBuildAutoUpdate({
    version: app.getVersion(),
    isPackaged: app.isPackaged,
    appName,
    execPath: process.execPath,
    env
  })
}
