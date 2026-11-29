import { app } from 'electron'
import {
  isPackagedPersonalDevApp,
  PERSONAL_DEV_APP_ID
} from '../../shared/app-lifecycle/identity/personal-dev-identity'

const MACOS_PACKAGED_BUNDLE_ID = 'com.stablyai.orca'

// Dev launches run a rebranded Electron.app whose bundle ID the launcher exports.
export function getMacosNotificationBundleId(): string {
  const defaultBundleId = isPackagedPersonalDevApp({
    isPackaged: app.isPackaged,
    appName: typeof app.getName === 'function' ? app.getName() : null,
    execPath: process.execPath
  })
    ? PERSONAL_DEV_APP_ID
    : MACOS_PACKAGED_BUNDLE_ID
  return process.env.ORCA_DEV_MACOS_BUNDLE_ID ?? defaultBundleId
}
