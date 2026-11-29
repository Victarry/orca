import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  isPersonalDevBundleId,
  PERSONAL_DEV_USER_DATA_DIR_NAME
} from '../shared/app-lifecycle/identity/personal-dev-identity'

// Node-mode CLI code cannot read the package metadata inside app.asar.
declare const __ORCA_CLI_VERSION__: string | undefined

const SAFE_USER_DATA_DIR_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function readCliPackageStringField(field: string, runtimeDir = __dirname): string | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(runtimeDir, '..', 'package.json'), 'utf8'))
    if (!parsed || typeof parsed !== 'object' || !(field in parsed)) {
      return null
    }
    const descriptor = Object.getOwnPropertyDescriptor(parsed, field)
    return typeof descriptor?.value === 'string' && descriptor.value.length > 0
      ? descriptor.value
      : null
  } catch {
    return null
  }
}

// Node-mode CLI code cannot read the package metadata inside app.asar.
export function readOrcaCliVersion(runtimeDir = __dirname): string | null {
  const fromPackage = readCliPackageStringField('version', runtimeDir)
  if (fromPackage) {
    return fromPackage
  }
  // Standalone AOT builds embed the version at compile time when no sibling package.json exists.
  return typeof __ORCA_CLI_VERSION__ === 'string' && __ORCA_CLI_VERSION__.length > 0
    ? __ORCA_CLI_VERSION__
    : null
}

/** Read a packaged fork's stamped userData folder name from unpacked `out/package.json`. */
export function readPackagedCliUserDataDirName(runtimeDir = __dirname): string | null {
  const explicit = readCliPackageStringField('orcaUserDataDirName', runtimeDir)?.trim() ?? ''
  if (explicit && SAFE_USER_DATA_DIR_NAME.test(explicit)) {
    return explicit
  }
  const appId = readCliPackageStringField('orcaAppId', runtimeDir)
  return isPersonalDevBundleId(appId) ? PERSONAL_DEV_USER_DATA_DIR_NAME : null
}
