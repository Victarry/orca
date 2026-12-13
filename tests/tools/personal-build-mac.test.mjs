import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  assertAppNotRunning,
  assertProdRollbackReady,
  buildMacMenuBarOptions,
  buildMacNativeHelperArgs,
  buildPersonalMacPlan,
  DEFAULT_SIGN_IDENTITY,
  findRunningProcessesForApp,
  formatUsage,
  parseCodesigningIdentities,
  parsePersonalBuildArgs,
  QUICK_REGRESSION_TESTS,
  removeAppPathRobustly,
  resolveChannelConfig,
  resolveSigningIdentity,
  swapBundleAtomically,
  validateStagedBundleMetadata
} from '../../scripts/personal-build-mac.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '../..')

describe('parsePersonalBuildArgs', () => {
  it('defaults safely to dev channel without installing', () => {
    expect(parsePersonalBuildArgs([], {})).toEqual({
      channel: 'dev',
      install: false,
      installOnly: false,
      allowCommitMismatch: false,
      rollback: false,
      signIdentity: null,
      skipTests: false,
      dryRun: false,
      help: false
    })
  })

  it('parses flags including --install-only and ORCA_PERSONAL_SIGN_IDENTITY env default', () => {
    expect(
      parsePersonalBuildArgs(['--channel', 'prod', '--install', '--skip-tests', '--dry-run'], {
        ORCA_PERSONAL_SIGN_IDENTITY: 'My Local Cert'
      })
    ).toEqual({
      channel: 'prod',
      install: true,
      installOnly: false,
      allowCommitMismatch: false,
      rollback: false,
      signIdentity: 'My Local Cert',
      skipTests: true,
      dryRun: true,
      help: false
    })

    expect(
      parsePersonalBuildArgs(
        ['--channel=prod', '--install-only', '--allow-commit-mismatch', '--dry-run'],
        {}
      )
    ).toMatchObject({
      channel: 'prod',
      install: false,
      installOnly: true,
      allowCommitMismatch: true,
      dryRun: true
    })

    expect(
      parsePersonalBuildArgs(['--channel=dev', '--sign-identity=Custom Cert'], {
        ORCA_PERSONAL_SIGN_IDENTITY: 'Env Cert'
      })
    ).toMatchObject({
      channel: 'dev',
      signIdentity: 'Custom Cert'
    })
  })

  it('rejects invalid channels, unknown flags, and unsafe flag combinations', () => {
    expect(() => parsePersonalBuildArgs(['--channel', 'beta'], {})).toThrow(/Invalid --channel/)
    expect(() => parsePersonalBuildArgs(['--rollback'], {})).toThrow(
      /only supported with --channel prod/
    )
    expect(() =>
      parsePersonalBuildArgs(['--channel', 'prod', '--rollback', '--install'], {})
    ).toThrow(/cannot be combined/)
    expect(() =>
      parsePersonalBuildArgs(['--channel', 'prod', '--rollback', '--install-only'], {})
    ).toThrow(/cannot be combined/)
    expect(() =>
      parsePersonalBuildArgs(['--channel', 'prod', '--install', '--install-only'], {})
    ).toThrow(/cannot be combined/)
    expect(() => parsePersonalBuildArgs(['--allow-commit-mismatch'], {})).toThrow(
      /only supported with --install-only/
    )
    expect(() => parsePersonalBuildArgs(['--bogus'], {})).toThrow(/Unknown argument/)
  })

  it('formats bilingual help text covering all required flags', () => {
    const usage = formatUsage()
    for (const flag of [
      '--channel',
      '--install',
      '--install-only',
      '--allow-commit-mismatch',
      '--rollback',
      '--sign-identity',
      '--skip-tests',
      '--dry-run',
      '--help'
    ]) {
      expect(usage).toContain(flag)
    }
  })
})

describe('QUICK_REGRESSION_TESTS', () => {
  it('includes the 75eabab7d7 plane-issue card tests and references only existing files', () => {
    expect(QUICK_REGRESSION_TESTS).toContain(
      'src/shared/worktree/row-display/card-properties.test.ts'
    )
    expect(QUICK_REGRESSION_TESTS).toContain(
      'src/main/persistence/loading-store/profile-loading/normalize-loaded-ui-state.test.ts'
    )
    expect(QUICK_REGRESSION_TESTS).toContain(
      'src/renderer/src/components/sidebar/workspace-card/details/plane-issue-card-display.test.tsx'
    )
    for (const relativeTestPath of QUICK_REGRESSION_TESTS) {
      expect(existsSync(resolve(REPO_ROOT, relativeTestPath))).toBe(true)
    }
  })
})

describe('resolveChannelConfig', () => {
  it('isolates dev channel identity and install target away from Orca.app', () => {
    expect(resolveChannelConfig('dev', 'arm64')).toEqual({
      channel: 'dev',
      appId: 'com.stablyai.orca.plane-dev',
      productName: 'Orca Plane Dev',
      userDataDirName: 'orca-plane-dev',
      computerUseBundleId: 'com.stablyai.orca.plane-dev.computer-use',
      menuBarBundleId: 'com.stablyai.orca.plane-dev.menu-bar',
      distAppRelativePath: 'dist/mac-arm64/Orca Plane Dev.app',
      distDmgRelativePath: 'dist/orca-plane-dev-macos-arm64.dmg',
      installAppPath: '/Applications/Orca Plane Dev.app',
      backupAppPath: null,
      personalDev: true
    })
  })

  it('configures prod channel with standard appId and Orca.prev.app backup path', () => {
    expect(resolveChannelConfig('prod', 'arm64')).toEqual({
      channel: 'prod',
      appId: 'com.stablyai.orca',
      productName: 'Orca',
      userDataDirName: 'orca',
      computerUseBundleId: 'com.stablyai.orca.computer-use',
      menuBarBundleId: 'com.stablyai.orca.menu-bar',
      distAppRelativePath: 'dist/mac-arm64/Orca.app',
      distDmgRelativePath: 'dist/orca-macos-arm64.dmg',
      installAppPath: '/Applications/Orca.app',
      backupAppPath: '/Applications/Orca.prev.app',
      personalDev: false
    })
  })
})

describe('resolveSigningIdentity', () => {
  const sampleSecurityOutput = [
    '  1) 0123456789ABCDEF0123456789ABCDEF01234567 "Orca Personal Local Sign"',
    '  2) FEDCBA9876543210FEDCBA9876543210FEDCBA98 "Apple Development: someone@example.com"',
    '     2 valid identities found'
  ].join('\n')

  it('auto-detects Orca Personal Local Sign when present in Keychain', () => {
    expect(parseCodesigningIdentities(sampleSecurityOutput)).toEqual([
      DEFAULT_SIGN_IDENTITY,
      'Apple Development: someone@example.com'
    ])
    expect(
      resolveSigningIdentity({ explicitIdentity: null, securityOutput: sampleSecurityOutput })
    ).toEqual({
      identity: DEFAULT_SIGN_IDENTITY,
      mode: 'certificate',
      source: 'keychain-auto',
      installedMatch: true,
      hint: null
    })
  })

  it('falls back to ad-hoc signing with a concise Keychain hint when certificate is missing', () => {
    const resolved = resolveSigningIdentity({
      explicitIdentity: null,
      securityOutput: '     0 valid identities found\n'
    })
    expect(resolved.identity).toBe('-')
    expect(resolved.mode).toBe('ad-hoc')
    expect(resolved.source).toBe('fallback')
    expect(resolved.hint).toContain(DEFAULT_SIGN_IDENTITY)
  })

  it('respects explicit certificate or explicit "-" ad-hoc override', () => {
    expect(
      resolveSigningIdentity({ explicitIdentity: '-', securityOutput: sampleSecurityOutput })
    ).toMatchObject({
      identity: '-',
      mode: 'ad-hoc',
      source: 'explicit'
    })
    expect(
      resolveSigningIdentity({
        explicitIdentity: 'Missing Cert',
        securityOutput: sampleSecurityOutput
      })
    ).toMatchObject({
      identity: 'Missing Cert',
      mode: 'certificate',
      source: 'explicit',
      installedMatch: false
    })
  })
})

describe('running process safety checks and rollback preconditions', () => {
  const psOutput = [
    '23963 /Applications/Orca.app/Contents/MacOS/Orca',
    '24020 /Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper --type=gpu-process',
    '24016 /Applications/Orca.app/Contents/Frameworks/Electron Framework.framework/Helpers/chrome_crashpad_handler',
    '24099 /Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper /Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/main/daemon-entry.js',
    '79440 /Applications/Orca Plane Dev.app/Contents/MacOS/Orca Plane Dev'
  ].join('\n')

  it('matches only processes belonging to the exact target .app bundle', () => {
    expect(
      findRunningProcessesForApp('/Applications/Orca.app', psOutput).map((p) => p.pid)
    ).toEqual([23963, 24020])
    expect(
      findRunningProcessesForApp('/Applications/Orca Plane Dev.app', psOutput).map((p) => p.pid)
    ).toEqual([79440])
  })

  it('refuses when target app is running and allows when stopped', () => {
    expect(() => assertAppNotRunning('/Applications/Orca.app', psOutput)).toThrow(
      /currently running \(PIDs: 23963, 24020\)/
    )
    expect(() =>
      assertAppNotRunning(
        '/Applications/Orca.app',
        '79440 /Applications/Orca Plane Dev.app/Contents/MacOS/Orca Plane Dev\n'
      )
    ).not.toThrow()
  })

  it('enforces backup presence and stopped Orca.app before prod rollback', () => {
    const base = {
      installAppPath: '/Applications/Orca.app',
      backupAppPath: '/Applications/Orca.prev.app'
    }
    expect(() => assertProdRollbackReady({ ...base, backupExists: false, psOutput: '' })).toThrow(
      /backup bundle not found/
    )
    expect(() => assertProdRollbackReady({ ...base, backupExists: true, psOutput })).toThrow(
      /currently running/
    )
    expect(() =>
      assertProdRollbackReady({
        ...base,
        backupExists: true,
        psOutput: '79440 /Applications/Orca Plane Dev.app/Contents/MacOS/Orca Plane Dev\n'
      })
    ).not.toThrow()
  })
})

describe('validateStagedBundleMetadata', () => {
  const devChannel = resolveChannelConfig('dev', 'arm64')
  const prodChannel = resolveChannelConfig('prod', 'arm64')
  const stagedMeta = (overrides) => ({
    distAppPath: '/repo/dist/mac-arm64/Orca.app',
    channelConfig: prodChannel,
    targetArch: 'arm64',
    expectedCommit: '1030127da284',
    appExists: true,
    infoPlist: {
      CFBundleIdentifier: 'com.stablyai.orca',
      CFBundleShortVersionString: '1.4.273-local.1795938650468.1030127da284'
    },
    compatibilityMetadata: {
      platform: 'darwin',
      architecture: 'arm64',
      commit: '1030127da284',
      version: '1.4.273-local.1795938650468.1030127da284'
    },
    ...overrides
  })

  it('accepts valid staged dev and prod bundles matching channel, arch, and HEAD commit', () => {
    expect(
      validateStagedBundleMetadata(
        stagedMeta({
          distAppPath: '/repo/dist/mac-arm64/Orca Plane Dev.app',
          channelConfig: devChannel,
          infoPlist: {
            CFBundleIdentifier: 'com.stablyai.orca.plane-dev',
            CFBundleShortVersionString: '1.4.273-local.1795938650468.1030127da284'
          },
          compatibilityMetadata: {
            appId: 'com.stablyai.orca.plane-dev',
            platform: 'darwin',
            architecture: 'arm64',
            commit: '1030127da284',
            version: '1.4.273-local.1795938650468.1030127da284'
          }
        })
      )
    ).toEqual({
      bundleId: 'com.stablyai.orca.plane-dev',
      version: '1.4.273-local.1795938650468.1030127da284',
      commit: '1030127da284',
      commitMatches: true
    })

    // Prod builds omit appId from orca-local-build.json while Info.plist carries com.stablyai.orca.
    expect(validateStagedBundleMetadata(stagedMeta({}))).toEqual({
      bundleId: 'com.stablyai.orca',
      version: '1.4.273-local.1795938650468.1030127da284',
      commit: '1030127da284',
      commitMatches: true
    })
  })

  it('rejects missing bundles, channel/Bundle ID mismatches, missing metadata, and stale commits', () => {
    expect(() =>
      validateStagedBundleMetadata(
        stagedMeta({ appExists: false, infoPlist: null, compatibilityMetadata: null })
      )
    ).toThrow(/Staged bundle not found/)

    expect(() =>
      validateStagedBundleMetadata(
        stagedMeta({
          infoPlist: { CFBundleIdentifier: 'com.stablyai.orca.plane-dev' },
          compatibilityMetadata: {
            appId: 'com.stablyai.orca.plane-dev',
            platform: 'darwin',
            architecture: 'arm64',
            commit: '1030127da284'
          }
        })
      )
    ).toThrow(/Bundle ID mismatch for --channel prod/)

    expect(() =>
      validateStagedBundleMetadata(
        stagedMeta({
          distAppPath: '/repo/dist/mac-arm64/Orca Plane Dev.app',
          channelConfig: devChannel,
          infoPlist: { CFBundleIdentifier: 'com.stablyai.orca.plane-dev' },
          compatibilityMetadata: {
            platform: 'darwin',
            architecture: 'arm64',
            commit: '1030127da284'
          }
        })
      )
    ).toThrow(/metadata channel mismatch for dev/)

    expect(() =>
      validateStagedBundleMetadata(
        stagedMeta({ compatibilityMetadata: null, compatibilityError: 'file not found' })
      )
    ).toThrow(/orca-local-build\.json/)

    const staleMeta = {
      platform: 'darwin',
      architecture: 'arm64',
      commit: 'oldcommit456',
      version: '1.4.273-local.1795938650468.oldcommit456'
    }
    expect(() =>
      validateStagedBundleMetadata(
        stagedMeta({ expectedCommit: 'newcommit123', compatibilityMetadata: staleMeta })
      )
    ).toThrow(/commit mismatch.*--allow-commit-mismatch/)

    expect(
      validateStagedBundleMetadata(
        stagedMeta({
          expectedCommit: 'newcommit123',
          allowCommitMismatch: true,
          compatibilityMetadata: staleMeta
        })
      )
    ).toMatchObject({
      bundleId: 'com.stablyai.orca',
      commit: 'oldcommit456',
      commitMatches: false
    })
  })
})

describe('buildPersonalMacPlan', () => {
  const buildIdentity = {
    commit: '1c530687226e',
    version: '1.4.273-local.1700000000000.1c530687226e'
  }
  const planFor = (argv, channel, identityInfo = null) =>
    buildPersonalMacPlan({
      options: parsePersonalBuildArgs(argv, {}),
      channelConfig: resolveChannelConfig(channel, 'arm64'),
      identityInfo,
      buildIdentity,
      targetArch: 'arm64',
      repoRoot: '/repo'
    })

  it('sets ORCA_PERSONAL_DEV=1 for dev builds and supports build-only staging for prod', () => {
    const devPlan = planFor(
      ['--channel', 'dev', '--install'],
      'dev',
      resolveSigningIdentity({ explicitIdentity: '-', securityOutput: '' })
    )
    expect(devPlan.builderEnv.ORCA_PERSONAL_DEV).toBe('1')
    expect(devPlan.builderEnv.CSC_IDENTITY_AUTO_DISCOVERY).toBe('false')
    expect(devPlan.installAppPath).toBe('/Applications/Orca Plane Dev.app')
    expect(devPlan.backupAppPath).toBeNull()

    const prodBuildOnlyPlan = planFor(
      ['--channel', 'prod'],
      'prod',
      resolveSigningIdentity({
        explicitIdentity: DEFAULT_SIGN_IDENTITY,
        securityOutput: `  1) 0123456789ABCDEF0123456789ABCDEF01234567 "${DEFAULT_SIGN_IDENTITY}"\n`
      })
    )
    expect(prodBuildOnlyPlan.mode).toBe('build-only')
    expect(prodBuildOnlyPlan.builderEnv.ORCA_PERSONAL_DEV).toBeNull()
    expect(prodBuildOnlyPlan.builderEnv.CSC_NAME).toBe(DEFAULT_SIGN_IDENTITY)
    expect(prodBuildOnlyPlan.installAppPath).toBeNull()
    expect(prodBuildOnlyPlan.steps.join('\n')).toContain('--channel prod --install-only')
  })

  it('plans decoupled --install-only steps for dev and prod without build/test stages', () => {
    const prodInstallOnlyPlan = planFor(
      ['--channel', 'prod', '--install-only', '--dry-run'],
      'prod'
    )
    expect(prodInstallOnlyPlan.mode).toBe('install-only')
    expect(prodInstallOnlyPlan.installAppPath).toBe('/Applications/Orca.app')
    expect(prodInstallOnlyPlan.backupAppPath).toBe('/Applications/Orca.prev.app')
    expect(prodInstallOnlyPlan.steps.some((step) => step.includes('build:desktop'))).toBe(false)
    expect(
      prodInstallOnlyPlan.steps.some((step) => step.includes('codesign --verify --deep --strict'))
    ).toBe(true)
    expect(
      prodInstallOnlyPlan.steps.some((step) => step.includes('/Applications/Orca.prev.app'))
    ).toBe(true)

    const devInstallOnlyPlan = planFor(
      ['--channel', 'dev', '--install-only', '--allow-commit-mismatch'],
      'dev'
    )
    expect(devInstallOnlyPlan.mode).toBe('install-only')
    expect(devInstallOnlyPlan.backupAppPath).toBeNull()
    expect(devInstallOnlyPlan.steps.join('\n')).toContain('--allow-commit-mismatch')
  })

  it('builds all required single-arch macOS native helpers including orca-socket-owner and Orca Menu Bar.app', () => {
    const devChannel = resolveChannelConfig('dev', 'arm64')
    const prodChannel = resolveChannelConfig('prod', 'arm64')
    const devHelpers = buildMacNativeHelperArgs(devChannel)
    const scripts = devHelpers.map((args) => args[0])
    expect(scripts).toEqual([
      'config/scripts/native-build/macos/build-computer-macos.mjs',
      'config/scripts/native-build/macos/build-keyboard-layout-macos.mjs',
      'config/scripts/native-build/macos/build-notification-status-macos.mjs',
      'config/scripts/native-build/macos/build-process-footprint-macos.mjs',
      'config/scripts/native-build/macos/build-socket-owner-macos.mjs'
    ])
    for (const helperScript of scripts) {
      expect(existsSync(resolve(REPO_ROOT, helperScript))).toBe(true)
    }
    expect(
      existsSync(resolve(REPO_ROOT, 'config/scripts/native-build/macos/build-menu-bar-macos.mjs'))
    ).toBe(true)
    expect(devHelpers[2]).toEqual([
      'config/scripts/native-build/macos/build-notification-status-macos.mjs',
      '--single-arch',
      '--bundle-id',
      'com.stablyai.orca.plane-dev'
    ])
    expect(buildMacMenuBarOptions(devChannel)).toEqual({
      singleArch: true,
      bundleId: 'com.stablyai.orca.plane-dev.menu-bar'
    })
    expect(buildMacMenuBarOptions(prodChannel)).toEqual({
      singleArch: true,
      bundleId: 'com.stablyai.orca.menu-bar'
    })
  })
})

describe('macOS app bundle cleanup resilience (ENOTEMPTY)', () => {
  const errnoError = (code) => Object.assign(new Error(`${code}: directory not empty`), { code })

  it('falls back to /bin/rm -rf when rmSync throws ENOTEMPTY and verifies path is gone', () => {
    let present = true
    const rmSyncSpy = vi.fn(() => {
      throw errnoError('ENOTEMPTY')
    })
    const spawnSpy = vi.fn(() => {
      present = false
      return { status: 0, stdout: '', stderr: '' }
    })
    const result = removeAppPathRobustly('/Applications/.Orca.prev.app.old.21039', {
      platform: 'darwin',
      deps: {
        existsSync: () => present,
        rmSync: rmSyncSpy,
        spawnSync: spawnSpy,
        sleep: () => {},
        warn: vi.fn()
      }
    })
    expect(result).toEqual({ removed: true, usedFallback: true, warning: null })
    expect(rmSyncSpy).toHaveBeenCalledWith('/Applications/.Orca.prev.app.old.21039', {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200
    })
    expect(spawnSpy).toHaveBeenCalledWith(
      '/bin/rm',
      ['-rf', '--', '/Applications/.Orca.prev.app.old.21039'],
      { encoding: 'utf8' }
    )
  })

  it('retries /bin/rm -rf on EBUSY/EPERM with backoff until the path is cleared', () => {
    let present = true
    const sleeps = []
    const spawnSpy = vi.fn(() => {
      if (spawnSpy.mock.calls.length === 1) {
        return { status: 1, stdout: '', stderr: 'Resource busy' }
      }
      present = false
      return { status: 0, stdout: '', stderr: '' }
    })
    const result = removeAppPathRobustly('/Applications/.Orca.app.old.999', {
      platform: 'darwin',
      fallbackDelayMs: 100,
      deps: {
        existsSync: () => present,
        rmSync: () => {
          throw errnoError('EBUSY')
        },
        spawnSync: spawnSpy,
        sleep: (ms) => sleeps.push(ms),
        warn: vi.fn()
      }
    })
    expect(result).toEqual({ removed: true, usedFallback: true, warning: null })
    expect(spawnSpy).toHaveBeenCalledTimes(2)
    expect(sleeps).toEqual([100])
  })

  it('warns without interrupting backup/install when post-swap .old.<pid> cleanup fails, but fails fast on pre-swap staging errors', () => {
    const target = '/Applications/Orca.prev.app'
    const staging = `/Applications/.Orca.prev.app.staging.${process.pid}`
    const displaced = `/Applications/.Orca.prev.app.old.${process.pid}`
    const existing = new Set(['/Applications/Orca.app', target])
    const warnSpy = vi.fn()
    const spawnSpy = vi.fn(() => ({ status: 1, stdout: '', stderr: 'Directory not empty' }))
    const robustRemove = (path, opts) =>
      removeAppPathRobustly(path, {
        ...opts,
        platform: 'darwin',
        deps: {
          existsSync: (p) => existing.has(p),
          rmSync: () => {
            throw errnoError('ENOTEMPTY')
          },
          spawnSync: spawnSpy,
          sleep: () => {},
          warn: warnSpy
        }
      })

    expect(() =>
      swapBundleAtomically('/Applications/Orca.app', target, {
        copySource: true,
        cwd: '/repo',
        deps: {
          existsSync: (p) => existing.has(p),
          renameSync: (from, to) => {
            existing.delete(from)
            existing.add(to)
          },
          runChecked: (cmd, args) => {
            if (cmd === 'ditto') {
              existing.add(args[1])
            }
          },
          removePath: robustRemove
        }
      })
    ).not.toThrow()
    expect(existing.has(target)).toBe(true)
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(displaced))
    expect(spawnSpy).toHaveBeenCalledTimes(3)

    // Pre-swap staging paths that refuse to clear must abort strictly before touching target.
    existing.delete(displaced)
    existing.add(staging)
    const moveSpy = vi.fn()
    expect(() =>
      swapBundleAtomically('/Applications/Orca.app', target, {
        copySource: true,
        cwd: '/repo',
        deps: {
          existsSync: (p) => existing.has(p),
          renameSync: moveSpy,
          runChecked: vi.fn(),
          removePath: robustRemove
        }
      })
    ).toThrow(/Failed to remove .*\.Orca\.prev\.app\.staging\./)
    expect(moveSpy).not.toHaveBeenCalled()
  })
})
