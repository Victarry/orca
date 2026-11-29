import { describe, expect, it } from 'vitest'
import {
  assertAppNotRunning,
  assertProdRollbackReady,
  buildPersonalMacPlan,
  DEFAULT_SIGN_IDENTITY,
  findRunningProcessesForApp,
  formatUsage,
  parseCodesigningIdentities,
  parsePersonalBuildArgs,
  resolveChannelConfig,
  resolveSigningIdentity
} from '../../scripts/personal-build-mac.mjs'

describe('parsePersonalBuildArgs', () => {
  it('defaults safely to dev channel without installing', () => {
    expect(parsePersonalBuildArgs([], {})).toEqual({
      channel: 'dev',
      install: false,
      rollback: false,
      signIdentity: null,
      skipTests: false,
      dryRun: false,
      help: false
    })
  })

  it('parses flags and respects ORCA_PERSONAL_SIGN_IDENTITY env default', () => {
    expect(
      parsePersonalBuildArgs(['--channel', 'prod', '--install', '--skip-tests', '--dry-run'], {
        ORCA_PERSONAL_SIGN_IDENTITY: 'My Local Cert'
      })
    ).toEqual({
      channel: 'prod',
      install: true,
      rollback: false,
      signIdentity: 'My Local Cert',
      skipTests: true,
      dryRun: true,
      help: false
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
    expect(() => parsePersonalBuildArgs(['--bogus'], {})).toThrow(/Unknown argument/)
  })

  it('formats bilingual help text covering all required flags', () => {
    const usage = formatUsage()
    for (const flag of [
      '--channel',
      '--install',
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

describe('resolveChannelConfig', () => {
  it('isolates dev channel identity and install target away from Orca.app', () => {
    expect(resolveChannelConfig('dev', 'arm64')).toEqual({
      channel: 'dev',
      appId: 'com.stablyai.orca.plane-dev',
      productName: 'Orca Plane Dev',
      userDataDirName: 'orca-plane-dev',
      computerUseBundleId: 'com.stablyai.orca.plane-dev.computer-use',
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
    expect(() =>
      assertProdRollbackReady({
        installAppPath: '/Applications/Orca.app',
        backupAppPath: '/Applications/Orca.prev.app',
        backupExists: false,
        psOutput: ''
      })
    ).toThrow(/backup bundle not found/)

    expect(() =>
      assertProdRollbackReady({
        installAppPath: '/Applications/Orca.app',
        backupAppPath: '/Applications/Orca.prev.app',
        backupExists: true,
        psOutput
      })
    ).toThrow(/currently running/)

    expect(() =>
      assertProdRollbackReady({
        installAppPath: '/Applications/Orca.app',
        backupAppPath: '/Applications/Orca.prev.app',
        backupExists: true,
        psOutput: '79440 /Applications/Orca Plane Dev.app/Contents/MacOS/Orca Plane Dev\n'
      })
    ).not.toThrow()
  })
})

describe('buildPersonalMacPlan', () => {
  it('sets ORCA_PERSONAL_DEV=1 for dev builds and clears it for prod builds', () => {
    const devPlan = buildPersonalMacPlan({
      options: parsePersonalBuildArgs(['--channel', 'dev', '--install'], {}),
      channelConfig: resolveChannelConfig('dev', 'arm64'),
      identityInfo: resolveSigningIdentity({ explicitIdentity: '-', securityOutput: '' }),
      buildIdentity: {
        commit: '1c530687226e',
        version: '1.4.273-local.1700000000000.1c530687226e'
      },
      targetArch: 'arm64',
      repoRoot: '/repo'
    })
    expect(devPlan.builderEnv.ORCA_PERSONAL_DEV).toBe('1')
    expect(devPlan.builderEnv.CSC_IDENTITY_AUTO_DISCOVERY).toBe('false')
    expect(devPlan.installAppPath).toBe('/Applications/Orca Plane Dev.app')
    expect(devPlan.backupAppPath).toBeNull()

    const prodPlan = buildPersonalMacPlan({
      options: parsePersonalBuildArgs(['--channel', 'prod', '--install'], {}),
      channelConfig: resolveChannelConfig('prod', 'arm64'),
      identityInfo: resolveSigningIdentity({
        explicitIdentity: DEFAULT_SIGN_IDENTITY,
        securityOutput: `  1) 0123456789ABCDEF0123456789ABCDEF01234567 "${DEFAULT_SIGN_IDENTITY}"\n`
      }),
      buildIdentity: {
        commit: '1c530687226e',
        version: '1.4.273-local.1700000000000.1c530687226e'
      },
      targetArch: 'arm64',
      repoRoot: '/repo'
    })
    expect(prodPlan.builderEnv.ORCA_PERSONAL_DEV).toBeNull()
    expect(prodPlan.builderEnv.CSC_NAME).toBe(DEFAULT_SIGN_IDENTITY)
    expect(prodPlan.installAppPath).toBe('/Applications/Orca.app')
    expect(prodPlan.backupAppPath).toBe('/Applications/Orca.prev.app')
  })
})
