import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { signMacApp } from '../../config/scripts/desktop-distribution/macos/sign-mac-app.mjs'
import { DEFAULT_SIGN_IDENTITY } from '../../scripts/personal-build-mac.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '../..')
const cjsRequire = createRequire(import.meta.url)

function loadElectronBuilderConfigWithEnv(overrides) {
  const configPath = resolve(REPO_ROOT, 'config/electron-builder.config.cjs')
  const keys = [
    'CSC_NAME',
    'ORCA_MAC_RELEASE',
    'ORCA_MAC_HOURLY',
    'ORCA_MAC_DAILY',
    'ORCA_MAC_ADHOC',
    'ORCA_PERSONAL_DEV'
  ]
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  try {
    for (const key of keys) {
      delete process.env[key]
    }
    for (const [key, value] of Object.entries(overrides)) {
      if (value !== undefined) {
        process.env[key] = value
      }
    }
    delete cjsRequire.cache[configPath]
    return cjsRequire(configPath)
  } finally {
    delete cjsRequire.cache[configPath]
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

describe('batched local macOS certificate signing config', () => {
  const expectedSignerPath = resolve(
    REPO_ROOT,
    'config/scripts/desktop-distribution/macos/sign-mac-app.mjs'
  )

  it('enables batched sign-mac-app with timestamp="none" when CSC_NAME is a local certificate', () => {
    const localCertConfig = loadElectronBuilderConfigWithEnv({
      CSC_NAME: DEFAULT_SIGN_IDENTITY,
      ORCA_PERSONAL_DEV: '1'
    })
    expect(localCertConfig.mac.sign).toBe(expectedSignerPath)
    expect(localCertConfig.mac.timestamp).toBe('none')
    expect(localCertConfig.mac.hardenedRuntime).toBe(false)
    expect(localCertConfig.mac.notarize).toBe(false)

    const adHocConfig = loadElectronBuilderConfigWithEnv({ CSC_NAME: '-' })
    expect(adHocConfig.mac.sign).toBeUndefined()
    expect(adHocConfig.mac.timestamp).toBeUndefined()

    const releaseConfig = loadElectronBuilderConfigWithEnv({
      ORCA_MAC_RELEASE: '1',
      CSC_NAME: 'Developer ID Application: Example'
    })
    expect(releaseConfig.mac.sign).toBe(expectedSignerPath)
    expect(releaseConfig.mac.timestamp).toBeUndefined()
    expect(releaseConfig.mac.hardenedRuntime).toBe(true)
    expect(releaseConfig.mac.notarize).toBe(true)
  })

  it('preserves timestamp="none" and batchCodesignCalls=true through signMacApp', async () => {
    const signSpy = vi.fn().mockResolvedValue(undefined)
    const retrySpy = vi.fn((fn) => fn())
    await signMacApp(
      {
        app: '/tmp/Orca Plane Dev.app',
        optionsForFile: () => ({
          entitlements: 'resources/build/entitlements.mac.plist',
          hardenedRuntime: false,
          timestamp: 'none'
        })
      },
      { sign: signSpy, retry: retrySpy }
    )
    expect(retrySpy).toHaveBeenCalledTimes(1)
    expect(signSpy).toHaveBeenCalledTimes(1)
    const callOptions = signSpy.mock.calls[0][0]
    expect(callOptions.batchCodesignCalls).toBe(true)
    expect(callOptions.optionsForFile('/tmp/Orca Plane Dev.app/Contents/MacOS/Orca', {})).toEqual({
      entitlements: 'resources/build/entitlements.mac.plist',
      hardenedRuntime: false,
      timestamp: 'none'
    })
    expect(
      callOptions.optionsForFile(
        '/tmp/Orca Plane Dev.app/Contents/Resources/node_modules/serve-sim/dist/simduo/serve-sim-duo-hid',
        {}
      )
    ).toEqual({
      entitlements: ['com.apple.security.cs.allow-dyld-environment-variables'],
      hardenedRuntime: false,
      timestamp: 'none'
    })
  })
})
