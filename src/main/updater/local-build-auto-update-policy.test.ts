import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { app, powerMonitor } from 'electron'
import {
  ENABLE_LOCAL_AUTO_UPDATE_ENV,
  isLocalBuildVersion,
  shouldDisableLocalBuildAutoUpdate
} from './local-build-auto-update-policy'
import { UpdaterSetup } from './lifecycle/updater-setup'

const mockState = vi.hoisted(() => ({
  version: '1.4.273-local.1795926439784.1c530687226e',
  appName: 'Orca',
  isPackaged: true,
  checkForUpdatesCalls: 0,
  downloadUpdateCalls: 0,
  quitAndInstallCalls: 0,
  setFeedUrlCalls: 0,
  nudgeFetchCalls: 0
}))

vi.mock('electron', async () => {
  const { EventEmitter: EE } = await import('node:events')
  return {
    app: Object.assign(new EE(), {
      get isPackaged() {
        return mockState.isPackaged
      },
      getVersion: () => mockState.version,
      getName: () => mockState.appName
    }),
    autoUpdater: new EE(),
    powerMonitor: new EE()
  }
})

vi.mock('./mac-install/shipit-leftover-recovery', () => ({
  prepareThisProcessShipItStaging: () => null
}))
vi.mock('./mac-install/macos-shipit-scheduling', () => ({
  configureMacShipItScheduling: () => {}
}))
vi.mock('./electron-updater-loader', () => ({
  loadElectronAutoUpdater: () => fakeAutoUpdater
}))
vi.mock('./releases/updater-prerelease-feed', () => ({
  fetchNewerReleaseTagsWithReadiness: async () => ({
    state: 'ready',
    tags: ['v1.4.274']
  }),
  fetchLatestStableReleaseTag: async () => 'v1.4.274'
}))
vi.mock('./releases/updater-changelog', () => ({
  fetchChangelog: async () => null
}))
vi.mock('./nudges/nudge-campaign', () => ({
  fetchNudge: async () => {
    mockState.nudgeFetchCalls += 1
    return null
  },
  shouldApplyNudge: () => false
}))

const fakeAutoUpdater = Object.assign(new EventEmitter(), {
  autoDownload: false,
  autoInstallOnAppQuit: false,
  allowDowngrade: false,
  disableDifferentialDownload: false,
  autoRunAppAfterInstall: true,
  logger: null,
  setFeedURL: () => {
    mockState.setFeedUrlCalls += 1
  },
  checkForUpdates: async () => {
    mockState.checkForUpdatesCalls += 1
    fakeAutoUpdater.emit('checking-for-update')
    fakeAutoUpdater.emit('update-not-available', { version: '1.4.274' })
  },
  downloadUpdate: async () => {
    mockState.downloadUpdateCalls += 1
    return []
  },
  quitAndInstall: () => {
    mockState.quitAndInstallCalls += 1
  }
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  delete process.env[ENABLE_LOCAL_AUTO_UPDATE_ENV]
  mockState.version = '1.4.273-local.1795926439784.1c530687226e'
  mockState.appName = 'Orca'
  mockState.isPackaged = true
  mockState.checkForUpdatesCalls = 0
  mockState.downloadUpdateCalls = 0
  mockState.quitAndInstallCalls = 0
  mockState.setFeedUrlCalls = 0
  mockState.nudgeFetchCalls = 0
  app.removeAllListeners()
  powerMonitor.removeAllListeners()
  fakeAutoUpdater.removeAllListeners()
})

describe('isLocalBuildVersion', () => {
  it.each([
    '1.4.273-local.1795926439784.1c530687226e',
    'v1.4.273-local.1795926439784.abc123',
    '1.4.273-rc.1.local.1795926439784.abc123',
    '1.4.273-local'
  ])('recognizes local self-built version %s', (version) => {
    expect(isLocalBuildVersion(version)).toBe(true)
  })

  it.each([
    '1.4.274',
    '1.4.274-rc.1',
    '1.4.274-perf.2',
    '1.4.274-hourly.202607281400',
    '1.4.274-daily.202607281400',
    '1.4.274-adhoc.20260728140000',
    '1.4.274-localhost.1',
    ''
  ])('leaves official or non-local version %s unaffected', (version) => {
    expect(isLocalBuildVersion(version)).toBe(false)
  })
})

describe('shouldDisableLocalBuildAutoUpdate', () => {
  it('disables auto-updates for local builds by default and allows opt-in via env', () => {
    const version = '1.4.273-local.1795926439784.1c530687226e'
    expect(shouldDisableLocalBuildAutoUpdate({ version, isPackaged: true, env: {} })).toBe(true)
    expect(
      shouldDisableLocalBuildAutoUpdate({
        version,
        isPackaged: true,
        env: { [ENABLE_LOCAL_AUTO_UPDATE_ENV]: '1' }
      })
    ).toBe(false)
  })

  it('disables auto-updates for packaged Orca Plane Dev bundles even without -local version', () => {
    expect(
      shouldDisableLocalBuildAutoUpdate({
        version: '1.4.274',
        isPackaged: true,
        appName: 'Orca Plane Dev',
        env: {}
      })
    ).toBe(true)
    expect(
      shouldDisableLocalBuildAutoUpdate({
        version: '1.4.274',
        isPackaged: true,
        appName: 'Orca',
        env: {}
      })
    ).toBe(false)
  })
})

describe('UpdaterSetup local self-built protection', () => {
  it('skips initialization, timers, checks, downloads, and installs on local builds', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const updater = new UpdaterSetup()

    updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => 0 })
    expect(mockState.setFeedUrlCalls).toBe(0)
    expect(mockState.checkForUpdatesCalls).toBe(0)
    expect(mockState.nudgeFetchCalls).toBe(0)
    expect(app.listenerCount('browser-window-focus')).toBe(0)
    expect(powerMonitor.listenerCount('resume')).toBe(0)
    expect(updater.getRemoteServerUpdateSupport()).toEqual({
      installMode: 'interactive',
      automatic: false,
      reason: 'updater-unavailable'
    })

    updater.checkForUpdates()
    await vi.advanceTimersByTimeAsync(10)
    expect(updater.getUpdateStatus()).toEqual({ state: 'not-available' })
    expect(mockState.checkForUpdatesCalls).toBe(0)

    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(10)
    expect(updater.getUpdateStatus()).toEqual({ state: 'not-available', userInitiated: true })
    expect(mockState.checkForUpdatesCalls).toBe(0)

    updater.downloadUpdate(true)
    updater.quitAndInstall('manual')
    updater.applyTeamPolicyBeforeQuit()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(mockState.downloadUpdateCalls).toBe(0)
    expect(mockState.quitAndInstallCalls).toBe(0)
  })

  it('preserves standard updater initialization for official release versions', async () => {
    vi.useFakeTimers({ now: 0 })
    mockState.version = '1.4.274'
    const updater = new UpdaterSetup()

    updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.now() })
    expect(mockState.setFeedUrlCalls).toBe(1)
    expect(app.listenerCount('browser-window-focus')).toBe(1)
    expect(powerMonitor.listenerCount('resume')).toBe(1)

    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(10)
    expect(mockState.checkForUpdatesCalls).toBe(1)
  })

  it('re-enables updater on local builds when ORCA_ENABLE_LOCAL_AUTO_UPDATE=1 is set', async () => {
    vi.useFakeTimers({ now: 0 })
    process.env[ENABLE_LOCAL_AUTO_UPDATE_ENV] = '1'
    const updater = new UpdaterSetup()

    updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.now() })
    expect(mockState.setFeedUrlCalls).toBe(1)

    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(10)
    expect(mockState.checkForUpdatesCalls).toBe(1)
  })
})
