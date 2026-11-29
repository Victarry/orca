import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, statSync } from 'node:fs'
import {
  findTransport,
  getRuntimeMetadataPath,
  type RuntimeMetadata
} from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  DEFAULT_ORCA_USER_DATA_DIR_NAME,
  isPersonalDevExecutablePath,
  PERSONAL_DEV_USER_DATA_DIR_NAME
} from '../../../shared/app-lifecycle/identity/personal-dev-identity'
import { readPackagedCliUserDataDirName } from '../../cli-version'
import { runtimeAccessDeniedError } from '../connection/runtime-access-denied'
import { RuntimeClientError } from '../connection/types'

export function readMetadata(userDataPath: string): RuntimeMetadata {
  const metadataPath = getRuntimeMetadataPath(userDataPath)
  try {
    const metadata = JSON.parse(readFileSync(metadataPath, 'utf8')) as RuntimeMetadata | null
    if (!metadata || !findTransport(metadata, 'unix', 'named-pipe') || !metadata.authToken) {
      throw new RuntimeClientError(
        'runtime_unavailable',
        `Orca runtime metadata is incomplete at ${metadataPath}`
      )
    }
    return metadata
  } catch (error) {
    if (error instanceof RuntimeClientError) {
      throw error
    }
    const denied = error instanceof Error ? runtimeAccessDeniedError(error, metadataPath) : null
    throw (
      denied ??
      new RuntimeClientError(
        'runtime_unavailable',
        `Could not read Orca runtime metadata at ${metadataPath}.`
      )
    )
  }
}

// Offline admission and serve preflight treat a denied read as absent; status opts in to report it.
export function tryReadMetadata(
  userDataPath: string,
  { throwOnAccessDenied = false }: { throwOnAccessDenied?: boolean } = {}
): RuntimeMetadata | null {
  const metadataPath = getRuntimeMetadataPath(userDataPath)
  try {
    return JSON.parse(readFileSync(metadataPath, 'utf8')) as RuntimeMetadata | null
  } catch (error) {
    const denied =
      throwOnAccessDenied && error instanceof Error
        ? runtimeAccessDeniedError(error, metadataPath)
        : null
    if (denied && shouldReportDenial(metadataPath)) {
      throw denied
    }
    return null
  }
}

function shouldReportDenial(path: string): boolean {
  const uid = process.getuid?.()
  // Windows has no uid to compare, and its EPERM can be a transient replace or an elevated run's file.
  if (uid === undefined) {
    return false
  }
  try {
    // Another user's file (e.g. left by sudo) is stale for us; a launch replaces it, as before.
    return statSync(path).uid === uid
  } catch {
    return true
  }
}

export type PlatformUserDataPathOptions = {
  userDataDirName?: string
  cliRuntimeDir?: string
  argvScriptPath?: string
  execPath?: string
}

/** Resolve the bundled app's default profile folder (`orca-plane-dev` for Personal Dev, `orca` otherwise). */
export function resolveDefaultUserDataDirName(options: PlatformUserDataPathOptions = {}): string {
  if (options.userDataDirName) {
    return options.userDataDirName
  }
  const packagedDirName = readPackagedCliUserDataDirName(options.cliRuntimeDir)
  if (packagedDirName) {
    return packagedDirName
  }
  if (
    isPersonalDevExecutablePath(options.argvScriptPath ?? process.argv[1]) ||
    isPersonalDevExecutablePath(options.execPath ?? process.execPath)
  ) {
    return PERSONAL_DEV_USER_DATA_DIR_NAME
  }
  return DEFAULT_ORCA_USER_DATA_DIR_NAME
}

export function getDefaultUserDataPath(
  platform: NodeJS.Platform = process.platform,
  homeDir = homedir(),
  options?: PlatformUserDataPathOptions
): string {
  if (process.env.ORCA_USER_DATA_PATH) {
    return process.env.ORCA_USER_DATA_PATH
  }
  return getPlatformUserDataPath(platform, homeDir, options)
}

/** The packaged app's own default profile, ignoring any CLI override. */
export function getPlatformUserDataPath(
  platform: NodeJS.Platform = process.platform,
  homeDir = homedir(),
  options?: PlatformUserDataPathOptions
): string {
  const dirName = resolveDefaultUserDataDirName(options)
  if (platform === 'darwin') {
    return join(homeDir, 'Library', 'Application Support', dirName)
  }
  if (platform === 'win32') {
    const appData = process.env.APPDATA
    if (!appData) {
      throw new RuntimeClientError(
        'runtime_unavailable',
        'APPDATA is not set, so the Orca runtime metadata path cannot be resolved.'
      )
    }
    return join(appData, dirName)
  }
  // Match Electron’s packaged userData path.
  return join(process.env.XDG_CONFIG_HOME || join(homeDir, '.config'), dirName)
}
