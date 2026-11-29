import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  isPackagedPersonalDevApp,
  isPersonalDevAppName,
  isPersonalDevBundleId,
  isPersonalDevExecutablePath,
  PERSONAL_DEV_APP_ID,
  PERSONAL_DEV_PRODUCT_NAME,
  PERSONAL_DEV_USER_DATA_DIR_NAME
} from '../../../shared/app-lifecycle/identity/personal-dev-identity'
import {
  RUNTIME_SOURCE_ID_ENV,
  RUNTIME_SOURCE_INCARNATION_ENV,
  RUNTIME_SOURCE_PROFILE_PATH_ENV
} from '../../../shared/remote-runtime/host-catalog/runtime-source-env'
import { hasExplicitUserDataDirArg, resolvePersonalDevUserDataPath } from './personal-dev-user-data'

const APP_DATA = join('/Users/tester', 'Library', 'Application Support')

describe('personal dev identity helpers', () => {
  it('identifies packaged Orca Plane Dev bundles without matching production Orca', () => {
    expect(isPersonalDevAppName(PERSONAL_DEV_PRODUCT_NAME)).toBe(true)
    expect(isPersonalDevAppName('Orca')).toBe(false)
    expect(isPersonalDevBundleId(PERSONAL_DEV_APP_ID)).toBe(true)
    expect(isPersonalDevBundleId('com.stablyai.orca')).toBe(false)
    expect(
      isPersonalDevExecutablePath('/Applications/Orca Plane Dev.app/Contents/MacOS/Orca Plane Dev')
    ).toBe(true)
    expect(isPersonalDevExecutablePath('/Applications/Orca.app/Contents/MacOS/Orca')).toBe(false)

    expect(
      isPackagedPersonalDevApp({
        isPackaged: true,
        appName: PERSONAL_DEV_PRODUCT_NAME,
        execPath: '/Applications/Orca Plane Dev.app/Contents/MacOS/Orca Plane Dev'
      })
    ).toBe(true)
    expect(
      isPackagedPersonalDevApp({
        isPackaged: false,
        appName: PERSONAL_DEV_PRODUCT_NAME,
        execPath: '/Applications/Orca Plane Dev.app/Contents/MacOS/Orca Plane Dev'
      })
    ).toBe(false)
    expect(
      isPackagedPersonalDevApp({
        isPackaged: true,
        appName: 'Orca',
        execPath: '/Applications/Orca.app/Contents/MacOS/Orca'
      })
    ).toBe(false)
  })
})

describe('resolvePersonalDevUserDataPath', () => {
  it('isolates packaged Orca Plane Dev userData into <appData>/orca-plane-dev by default', () => {
    expect(
      resolvePersonalDevUserDataPath({
        isPackaged: true,
        appName: PERSONAL_DEV_PRODUCT_NAME,
        execPath: '/Applications/Orca Plane Dev.app/Contents/MacOS/Orca Plane Dev',
        appDataPath: APP_DATA,
        argv: ['/Applications/Orca Plane Dev.app/Contents/MacOS/Orca Plane Dev'],
        hasUserDataDirSwitch: false,
        env: {}
      })
    ).toBe(join(APP_DATA, PERSONAL_DEV_USER_DATA_DIR_NAME))
  })

  it('leaves standard packaged Orca.app untouched', () => {
    expect(
      resolvePersonalDevUserDataPath({
        isPackaged: true,
        appName: 'Orca',
        execPath: '/Applications/Orca.app/Contents/MacOS/Orca',
        appDataPath: APP_DATA,
        argv: ['/Applications/Orca.app/Contents/MacOS/Orca'],
        hasUserDataDirSwitch: false,
        env: {}
      })
    ).toBeNull()
  })

  it('defers when --user-data-dir is explicitly supplied via argv or Chromium switch', () => {
    expect(hasExplicitUserDataDirArg(['--user-data-dir=/tmp/custom'])).toBe(true)
    expect(hasExplicitUserDataDirArg(['--user-data-dir', '/tmp/custom'])).toBe(true)
    expect(hasExplicitUserDataDirArg([], true)).toBe(true)

    expect(
      resolvePersonalDevUserDataPath({
        isPackaged: true,
        appName: PERSONAL_DEV_PRODUCT_NAME,
        execPath: '/Applications/Orca Plane Dev.app/Contents/MacOS/Orca Plane Dev',
        appDataPath: APP_DATA,
        argv: [
          '/Applications/Orca Plane Dev.app/Contents/MacOS/Orca Plane Dev',
          '--user-data-dir=/tmp/custom'
        ],
        hasUserDataDirSwitch: false,
        env: {}
      })
    ).toBeNull()

    expect(
      resolvePersonalDevUserDataPath({
        isPackaged: true,
        appName: PERSONAL_DEV_PRODUCT_NAME,
        execPath: '/Applications/Orca Plane Dev.app/Contents/MacOS/Orca Plane Dev',
        appDataPath: APP_DATA,
        argv: [],
        hasUserDataDirSwitch: true,
        env: {}
      })
    ).toBeNull()
  })

  it('respects explicit ORCA_USER_DATA_PATH while ignoring stale inherited parent Orca source paths', () => {
    const explicitProfile = join('/tmp', 'orca-plane-dev-custom')
    expect(
      resolvePersonalDevUserDataPath({
        isPackaged: true,
        appName: PERSONAL_DEV_PRODUCT_NAME,
        execPath: '/Applications/Orca Plane Dev.app/Contents/MacOS/Orca Plane Dev',
        appDataPath: APP_DATA,
        env: { ORCA_USER_DATA_PATH: explicitProfile }
      })
    ).toBe(resolve(explicitProfile))

    // Inherited from a parent /Applications/Orca.app terminal session: stay isolated in orca-plane-dev.
    const parentProdProfile = join(APP_DATA, 'orca')
    expect(
      resolvePersonalDevUserDataPath({
        isPackaged: true,
        appName: PERSONAL_DEV_PRODUCT_NAME,
        execPath: '/Applications/Orca Plane Dev.app/Contents/MacOS/Orca Plane Dev',
        appDataPath: APP_DATA,
        env: {
          ORCA_USER_DATA_PATH: parentProdProfile,
          [RUNTIME_SOURCE_ID_ENV]: 'prod-install',
          [RUNTIME_SOURCE_INCARNATION_ENV]: 'prod-incarnation',
          [RUNTIME_SOURCE_PROFILE_PATH_ENV]: parentProdProfile
        }
      })
    ).toBe(join(APP_DATA, PERSONAL_DEV_USER_DATA_DIR_NAME))
  })
})
