export const PERSONAL_DEV_APP_ID = 'com.stablyai.orca.plane-dev'
export const PERSONAL_DEV_PRODUCT_NAME = 'Orca Plane Dev'
export const PERSONAL_DEV_USER_DATA_DIR_NAME = 'orca-plane-dev'
export const PERSONAL_DEV_COMPUTER_USE_BUNDLE_ID = 'com.stablyai.orca.plane-dev.computer-use'
export const DEFAULT_ORCA_USER_DATA_DIR_NAME = 'orca'

const PERSONAL_DEV_APP_BUNDLE_SEGMENT = `/${PERSONAL_DEV_PRODUCT_NAME}.app/`
const PERSONAL_DEV_MACOS_EXEC_SUFFIX = `/Contents/MacOS/${PERSONAL_DEV_PRODUCT_NAME}`

export function isPersonalDevAppName(name: string | null | undefined): boolean {
  return name?.trim() === PERSONAL_DEV_PRODUCT_NAME
}

export function isPersonalDevBundleId(bundleId: string | null | undefined): boolean {
  return bundleId?.trim() === PERSONAL_DEV_APP_ID
}

export function isPersonalDevExecutablePath(targetPath: string | null | undefined): boolean {
  if (!targetPath) {
    return false
  }
  const normalized = targetPath.replaceAll('\\', '/')
  return (
    normalized.includes(PERSONAL_DEV_APP_BUNDLE_SEGMENT) ||
    normalized.endsWith(PERSONAL_DEV_MACOS_EXEC_SUFFIX)
  )
}

export function isPackagedPersonalDevApp(options: {
  isPackaged: boolean
  appName?: string | null
  execPath?: string | null
}): boolean {
  if (!options.isPackaged) {
    return false
  }
  return isPersonalDevAppName(options.appName) || isPersonalDevExecutablePath(options.execPath)
}
