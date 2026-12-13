#!/usr/bin/env node
// One-click local macOS build, signing, isolated dev / backed-up prod install, and rollback script.

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createLocalBuildVersion } from '../config/scripts/desktop-distribution/macos/build-mac-local.mjs'
import { buildMenuBarApp } from '../config/scripts/native-build/macos/build-menu-bar-macos.mjs'
import {
  formatElapsedSeconds,
  inspectStagedBundle,
  mergeEnv,
  printPlan,
  removeAppPathRobustly,
  runChecked,
  signAdHocOuterApp,
  swapBundleAtomically,
  validateStagedBundleMetadata,
  verifyPackagedApp,
  verifyStagedBundleReady
} from './personal-build-mac-staged.mjs'

export { removeAppPathRobustly, swapBundleAtomically, validateStagedBundleMetadata }

export const DEFAULT_SIGN_IDENTITY = 'Orca Personal Local Sign'
export const APPLICATIONS_DIR = '/Applications'

export const QUICK_REGRESSION_TESTS = [
  'src/main/updater/local-build-auto-update-policy.test.ts',
  'src/main/startup/profile-startup/personal-dev-user-data.test.ts',
  'src/main/bots/bot-home.test.ts',
  'src/cli/runtime/profile/metadata.test.ts',
  'tests/tools/personal-build-mac.test.mjs',
  'tests/tools/personal-build-mac-signing.test.mjs',
  'src/shared/plane/plane-issue-url.test.ts',
  'src/main/plane/plane-api-client.test.ts',
  'src/main/plane/plane-trigger-checker.test.ts',
  'src/cli/plane/plane.test.ts',
  'src/shared/worktree/row-display/card-properties.test.ts',
  'src/main/persistence/loading-store/profile-loading/normalize-loaded-ui-state.test.ts',
  'src/renderer/src/components/sidebar/workspace-card/details/plane-issue-card-display.test.tsx',
  'src/shared/sidebar-sections/sidebar-session-sections.test.ts',
  'src/renderer/src/store/slices/sidebar-sections/create-sidebar-sections-slice.test.ts',
  'src/renderer/src/components/sidebar/sections/sidebar-session-sections.test.tsx'
]

const REPO_ROOT = resolve(import.meta.dirname, '..')
const KEYCHAIN_HINT = [
  `No "${DEFAULT_SIGN_IDENTITY}" code-signing certificate found in Keychain; falling back to ad-hoc ("-") signing.`,
  'Tip: Create a local Code Signing cert named "Orca Personal Local Sign" in Keychain Access',
  '(钥匙串访问 → 证书助理 → 创建证书 → 类型选"代码签名") to retain TCC & safeStorage across rebuilds.',
  'See docs/personal-fork-maintenance.md for details.'
].join('\n')

export function formatUsage() {
  return [
    'Usage / 用法:',
    '  node scripts/personal-build-mac.mjs [options]',
    '  pnpm run build:mac:personal -- [options]',
    '',
    'Options / 选项:',
    '  --channel <dev|prod>       Build/install channel (default: dev / 默认 dev，避免误覆盖日常版)',
    '  --install                  Build & install .app into /Applications/ (default: stage in dist/ only)',
    '  --install-only             Skip build/tests; verify staged dist/ .app and atomically install it',
    '  --allow-commit-mismatch    With --install-only: permit installing a staged bundle from another HEAD',
    '  --rollback                 Prod only: restore /Applications/Orca.prev.app -> /Applications/Orca.app',
    `  --sign-identity "<name>"   Signing identity (env ORCA_PERSONAL_SIGN_IDENTITY -> "${DEFAULT_SIGN_IDENTITY}" -> "-")`,
    '  --skip-tests               Skip quick regression unit tests before building',
    '  --dry-run                  Print build/signing/install plan and exit without writing',
    '  -h, --help                 Show this help message / 显示帮助说明',
    '',
    'Examples / 示例:',
    '  node scripts/personal-build-mac.mjs --channel dev --dry-run',
    '  node scripts/personal-build-mac.mjs --channel dev --install',
    '  # Two-step minimal-downtime Prod upgrade / 最小断连窗口升级正式版两步法:',
    '  node scripts/personal-build-mac.mjs --channel prod',
    '  node scripts/personal-build-mac.mjs --channel prod --install-only',
    '  node scripts/personal-build-mac.mjs --channel prod --rollback'
  ].join('\n')
}

export function resolveChannelConfig(channel, arch = process.arch === 'x64' ? 'x64' : 'arm64') {
  const macOutDir = arch === 'x64' ? 'dist/mac' : `dist/mac-${arch}`
  if (channel === 'dev') {
    return {
      channel: 'dev',
      appId: 'com.stablyai.orca.plane-dev',
      productName: 'Orca Plane Dev',
      userDataDirName: 'orca-plane-dev',
      computerUseBundleId: 'com.stablyai.orca.plane-dev.computer-use',
      menuBarBundleId: 'com.stablyai.orca.plane-dev.menu-bar',
      distAppRelativePath: `${macOutDir}/Orca Plane Dev.app`,
      distDmgRelativePath: `dist/orca-plane-dev-macos-${arch}.dmg`,
      installAppPath: join(APPLICATIONS_DIR, 'Orca Plane Dev.app'),
      backupAppPath: null,
      personalDev: true
    }
  }
  if (channel === 'prod') {
    return {
      channel: 'prod',
      appId: 'com.stablyai.orca',
      productName: 'Orca',
      userDataDirName: 'orca',
      computerUseBundleId: 'com.stablyai.orca.computer-use',
      menuBarBundleId: 'com.stablyai.orca.menu-bar',
      distAppRelativePath: `${macOutDir}/Orca.app`,
      distDmgRelativePath: `dist/orca-macos-${arch}.dmg`,
      installAppPath: join(APPLICATIONS_DIR, 'Orca.app'),
      backupAppPath: join(APPLICATIONS_DIR, 'Orca.prev.app'),
      personalDev: false
    }
  }
  throw new Error(`Invalid --channel "${channel}". Expected "dev" or "prod".`)
}

export function parsePersonalBuildArgs(argv, env = process.env) {
  const options = {
    channel: 'dev',
    install: false,
    installOnly: false,
    allowCommitMismatch: false,
    rollback: false,
    signIdentity: env.ORCA_PERSONAL_SIGN_IDENTITY?.trim() || null,
    skipTests: false,
    dryRun: false,
    help: false
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--') {
      continue
    }
    if (arg === '--help' || arg === '-h') {
      options.help = true
    } else if (arg === '--install') {
      options.install = true
    } else if (arg === '--install-only') {
      options.installOnly = true
    } else if (arg === '--allow-commit-mismatch') {
      options.allowCommitMismatch = true
    } else if (arg === '--rollback') {
      options.rollback = true
    } else if (arg === '--skip-tests') {
      options.skipTests = true
    } else if (arg === '--dry-run') {
      options.dryRun = true
    } else if (arg === '--channel') {
      const value = argv[++index]
      if (!value || value.startsWith('-')) {
        throw new Error('Missing value for --channel (expected "dev" or "prod").')
      }
      options.channel = value
    } else if (arg.startsWith('--channel=')) {
      options.channel = arg.slice('--channel='.length)
    } else if (arg === '--sign-identity') {
      const value = argv[++index]?.trim()
      if (!value) {
        throw new Error('Missing value for --sign-identity.')
      }
      options.signIdentity = value
    } else if (arg.startsWith('--sign-identity=')) {
      const value = arg.slice('--sign-identity='.length).trim()
      if (!value) {
        throw new Error('Empty value for --sign-identity.')
      }
      options.signIdentity = value
    } else {
      throw new Error(`Unknown argument "${arg}". Run with --help for usage.`)
    }
  }
  if (options.channel !== 'dev' && options.channel !== 'prod') {
    throw new Error(`Invalid --channel "${options.channel}". Expected "dev" or "prod".`)
  }
  if (options.rollback && options.channel !== 'prod') {
    throw new Error('--rollback is only supported with --channel prod.')
  }
  if (options.rollback && options.install) {
    throw new Error('--rollback cannot be combined with --install.')
  }
  if (options.rollback && options.installOnly) {
    throw new Error('--rollback cannot be combined with --install-only.')
  }
  if (options.install && options.installOnly) {
    throw new Error('--install-only cannot be combined with --install.')
  }
  if (options.allowCommitMismatch && !options.installOnly) {
    throw new Error('--allow-commit-mismatch is only supported with --install-only.')
  }
  return options
}

export function parseCodesigningIdentities(securityOutput) {
  const names = []
  for (const line of (securityOutput ?? '').split(/\r?\n/)) {
    const match = /^\s*\d+\)\s+[0-9A-Fa-f]{40}\s+"([^"]+)"/.exec(line)
    if (match?.[1]) {
      names.push(match[1])
    }
  }
  return names
}

export function resolveSigningIdentity({ explicitIdentity, securityOutput }) {
  const installed = parseCodesigningIdentities(securityOutput)
  if (explicitIdentity) {
    return explicitIdentity === '-'
      ? { identity: '-', mode: 'ad-hoc', source: 'explicit', installedMatch: true, hint: null }
      : {
          identity: explicitIdentity,
          mode: 'certificate',
          source: 'explicit',
          installedMatch: installed.includes(explicitIdentity),
          hint: null
        }
  }
  if (installed.includes(DEFAULT_SIGN_IDENTITY)) {
    return {
      identity: DEFAULT_SIGN_IDENTITY,
      mode: 'certificate',
      source: 'keychain-auto',
      installedMatch: true,
      hint: null
    }
  }
  return {
    identity: '-',
    mode: 'ad-hoc',
    source: 'fallback',
    installedMatch: false,
    hint: KEYCHAIN_HINT
  }
}

export function findRunningProcessesForApp(appPath, psOutput) {
  const prefix = `${appPath.replace(/\/+$/, '')}/Contents/`
  const matches = []
  for (const rawLine of (psOutput ?? '').split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    const spaceIndex = trimmed.search(/\s/)
    if (!trimmed || spaceIndex === -1) {
      continue
    }
    const pid = Number.parseInt(trimmed.slice(0, spaceIndex), 10)
    const command = trimmed.slice(spaceIndex).trim()
    // Match active app/helper executables; ignore detached crashpad/daemon helpers that intentionally survive GUI quit.
    if (
      Number.isInteger(pid) &&
      command.startsWith(prefix) &&
      !command.includes('chrome_crashpad_handler') &&
      !command.includes('daemon-entry.js')
    ) {
      matches.push({ pid, command })
    }
  }
  return matches
}

export function assertAppNotRunning(appPath, psOutput) {
  const running = findRunningProcessesForApp(appPath, psOutput)
  if (running.length === 0) {
    return
  }
  const pidList = running
    .slice(0, 8)
    .map((entry) => entry.pid)
    .join(', ')
  const suffix = running.length > 8 ? ` (and ${running.length - 8} more)` : ''
  throw new Error(
    `Refusing to touch ${appPath} because it is currently running (PIDs: ${pidList}${suffix}). ` +
      `Please quit ${appPath} manually first; this script never force-kills running apps.`
  )
}

export function assertProdRollbackReady({ installAppPath, backupAppPath, backupExists, psOutput }) {
  if (!backupAppPath) {
    throw new Error('Rollback is only available for --channel prod.')
  }
  if (!backupExists) {
    throw new Error(`Cannot rollback: backup bundle not found at ${backupAppPath}.`)
  }
  assertAppNotRunning(installAppPath, psOutput)
}

export function buildPersonalMacPlan({
  options,
  channelConfig,
  identityInfo,
  buildIdentity,
  targetArch = process.arch === 'x64' ? 'x64' : 'arm64',
  repoRoot = REPO_ROOT
}) {
  const distAppPath = resolve(repoRoot, channelConfig.distAppRelativePath)
  const distDmgPath = resolve(repoRoot, channelConfig.distDmgRelativePath)
  const verificationAppPath =
    options.rollback || options.install || options.installOnly
      ? channelConfig.installAppPath
      : distAppPath

  if (options.rollback) {
    return {
      mode: 'rollback',
      channel: channelConfig.channel,
      targetArch,
      installAppPath: channelConfig.installAppPath,
      backupAppPath: channelConfig.backupAppPath,
      verificationAppPath,
      steps: [
        `Check ${channelConfig.backupAppPath} exists and ${channelConfig.installAppPath} is not running`,
        `Atomically restore ${channelConfig.backupAppPath} -> ${channelConfig.installAppPath}`,
        `Verify codesign --verify --strict "${channelConfig.installAppPath}"`,
        `Smoke test "${channelConfig.installAppPath}/Contents/Resources/bin/orca" plane --help`
      ]
    }
  }

  if (options.installOnly) {
    const commitRule = options.allowCommitMismatch
      ? 'commit mismatch allowed via --allow-commit-mismatch'
      : `commit=${buildIdentity.commit}`
    return {
      mode: 'install-only',
      channel: channelConfig.channel,
      targetArch,
      appId: channelConfig.appId,
      productName: channelConfig.productName,
      userDataDirName: channelConfig.userDataDirName,
      commit: buildIdentity.commit,
      allowCommitMismatch: options.allowCommitMismatch,
      distAppPath,
      distDmgPath,
      installAppPath: channelConfig.installAppPath,
      backupAppPath: channelConfig.backupAppPath,
      verificationAppPath,
      steps: [
        `Validate staged bundle exists at ${distAppPath}`,
        `Verify Info.plist CFBundleIdentifier === "${channelConfig.appId}" and orca-local-build.json matches channel=${channelConfig.channel}, arch=${targetArch} (${commitRule})`,
        `Verify staged bundle signature via codesign --verify --deep --strict "${distAppPath}"`,
        `Check ${channelConfig.installAppPath} is not running (never force-kill)`,
        ...(channelConfig.backupAppPath
          ? [
              `Backup existing ${channelConfig.installAppPath} -> ${channelConfig.backupAppPath} via ditto`
            ]
          : []),
        `Atomically install ${distAppPath} -> ${channelConfig.installAppPath} via ditto`,
        `Verify codesign --verify --strict "${channelConfig.installAppPath}"`,
        `Smoke test env -u ORCA_CLI_COMMAND -u ORCA_USER_DATA_PATH "${channelConfig.installAppPath}/Contents/Resources/bin/orca" plane --help`
      ]
    }
  }

  const builderEnv = {
    ORCA_BUILD_COMMIT: buildIdentity.commit,
    ORCA_LOCAL_BUILD_VERSION: buildIdentity.version,
    ORCA_COMPUTER_MACOS_BUNDLE_ID: channelConfig.computerUseBundleId,
    ORCA_PERSONAL_DEV: channelConfig.personalDev ? '1' : null,
    ...(identityInfo.mode === 'certificate'
      ? {
          CSC_NAME: identityInfo.identity,
          ORCA_COMPUTER_MACOS_SIGN_IDENTITY: identityInfo.identity,
          CSC_IDENTITY_AUTO_DISCOVERY: null
        }
      : {
          CSC_IDENTITY_AUTO_DISCOVERY: 'false',
          CSC_NAME: null,
          ORCA_COMPUTER_MACOS_SIGN_IDENTITY: null
        })
  }

  const steps = [
    ...(options.skipTests
      ? []
      : [`Run quick regression tests (${QUICK_REGRESSION_TESTS.length} files)`]),
    'Build desktop assets (pnpm run build:desktop)',
    `Build single-arch macOS native helpers (bundleId=${channelConfig.appId}, computerUse=${channelConfig.computerUseBundleId}, menuBar=${channelConfig.menuBarBundleId})`,
    'Ensure Electron native runtime (pnpm run ensure:electron-runtime)',
    `Package macOS ${targetArch} bundle & DMG via electron-builder (appId=${channelConfig.appId}, productName="${channelConfig.productName}", version=${buildIdentity.version})`,
    identityInfo.mode === 'certificate'
      ? `Verify batched Keychain certificate signature ("${identityInfo.identity}", timestamp=none)`
      : 'Seal modified Helper.app plists & outer .app with ad-hoc ("-") signature',
    ...(options.install
      ? [
          `Check ${channelConfig.installAppPath} is not running (never force-kill)`,
          ...(channelConfig.backupAppPath
            ? [
                `Backup existing ${channelConfig.installAppPath} -> ${channelConfig.backupAppPath} via ditto`
              ]
            : []),
          `Atomically install ${distAppPath} -> ${channelConfig.installAppPath} via ditto`
        ]
      : [
          `Stage signed bundle at ${distAppPath} (deploy later via --channel ${channelConfig.channel} --install-only)`
        ]),
    `Verify codesign --verify --strict "${verificationAppPath}"`,
    `Smoke test env -u ORCA_CLI_COMMAND -u ORCA_USER_DATA_PATH "${verificationAppPath}/Contents/Resources/bin/orca" plane --help`
  ]

  return {
    mode: options.install ? 'build-and-install' : 'build-only',
    channel: channelConfig.channel,
    targetArch,
    appId: channelConfig.appId,
    productName: channelConfig.productName,
    userDataDirName: channelConfig.userDataDirName,
    version: buildIdentity.version,
    commit: buildIdentity.commit,
    signing: identityInfo,
    distAppPath,
    distDmgPath,
    installAppPath: options.install ? channelConfig.installAppPath : null,
    backupAppPath: options.install ? channelConfig.backupAppPath : null,
    verificationAppPath,
    builderEnv,
    steps
  }
}

function readInstalledCodesigningOutput() {
  const result = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
    encoding: 'utf8'
  })
  return result.status === 0 ? result.stdout : ''
}

function readRunningProcessesOutput() {
  return execFileSync('ps', ['-axo', 'pid=,command='], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  })
}

function readCurrentBuildIdentity(repoRoot) {
  const packageJson = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
  const commit = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8'
  }).trim()
  return { commit, version: createLocalBuildVersion(packageJson.version, Date.now(), commit) }
}

function installBundle(distAppPath, channelConfig) {
  assertAppNotRunning(channelConfig.installAppPath, readRunningProcessesOutput())
  if (channelConfig.backupAppPath && existsSync(channelConfig.installAppPath)) {
    console.log(
      `[personal-build] Backing up ${channelConfig.installAppPath} -> ${channelConfig.backupAppPath}`
    )
    swapBundleAtomically(channelConfig.installAppPath, channelConfig.backupAppPath, {
      copySource: true,
      cwd: REPO_ROOT
    })
  }
  console.log(`[personal-build] Installing ${distAppPath} -> ${channelConfig.installAppPath}`)
  swapBundleAtomically(distAppPath, channelConfig.installAppPath, {
    copySource: true,
    cwd: REPO_ROOT
  })
}

function rollbackProdBundle(channelConfig) {
  assertProdRollbackReady({
    installAppPath: channelConfig.installAppPath,
    backupAppPath: channelConfig.backupAppPath,
    backupExists: existsSync(channelConfig.backupAppPath),
    psOutput: readRunningProcessesOutput()
  })
  swapBundleAtomically(channelConfig.backupAppPath, channelConfig.installAppPath, {
    copySource: false,
    cwd: REPO_ROOT
  })
  console.log(
    `[personal-build] Rolled back ${channelConfig.backupAppPath} -> ${channelConfig.installAppPath}`
  )
  verifyPackagedApp(channelConfig.installAppPath, REPO_ROOT)
}

export function buildMacNativeHelperArgs(channelConfig) {
  return [
    ['config/scripts/native-build/macos/build-computer-macos.mjs', '--single-arch'],
    ['config/scripts/native-build/macos/build-keyboard-layout-macos.mjs', '--single-arch'],
    [
      'config/scripts/native-build/macos/build-notification-status-macos.mjs',
      '--single-arch',
      '--bundle-id',
      channelConfig.appId
    ],
    ['config/scripts/native-build/macos/build-process-footprint-macos.mjs', '--single-arch'],
    ['config/scripts/native-build/macos/build-socket-owner-macos.mjs', '--single-arch']
  ]
}

export function buildMacMenuBarOptions(channelConfig) {
  return {
    singleArch: true,
    bundleId: channelConfig.menuBarBundleId
  }
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const startedAt = performance.now()
  const options = parsePersonalBuildArgs(argv, env)
  if (options.help) {
    console.log(formatUsage())
    return 0
  }
  if (process.platform !== 'darwin' && !options.dryRun) {
    throw new Error('scripts/personal-build-mac.mjs only runs on macOS (darwin).')
  }
  const targetArch = process.arch === 'x64' ? 'x64' : 'arm64'
  const channelConfig = resolveChannelConfig(options.channel, targetArch)
  const buildIdentity = readCurrentBuildIdentity(REPO_ROOT)
  const identityInfo =
    options.rollback || options.installOnly
      ? null
      : resolveSigningIdentity({
          explicitIdentity: options.signIdentity,
          securityOutput: process.platform === 'darwin' ? readInstalledCodesigningOutput() : ''
        })
  const plan = buildPersonalMacPlan({
    options,
    channelConfig,
    identityInfo,
    buildIdentity,
    targetArch,
    repoRoot: REPO_ROOT
  })
  const stagedInspection = options.installOnly ? inspectStagedBundle(plan.distAppPath) : null
  printPlan(plan, stagedInspection)
  if (options.dryRun) {
    return 0
  }
  if (options.rollback) {
    rollbackProdBundle(channelConfig)
    return 0
  }
  if (options.installOnly) {
    verifyStagedBundleReady({
      distAppPath: plan.distAppPath,
      channelConfig,
      targetArch,
      expectedCommit: buildIdentity.commit,
      allowCommitMismatch: options.allowCommitMismatch,
      cwd: REPO_ROOT
    })
    installBundle(plan.distAppPath, channelConfig)
    verifyPackagedApp(channelConfig.installAppPath, REPO_ROOT)
    console.log(
      `[personal-build] Install-only deployment completed in ${formatElapsedSeconds(startedAt)}.`
    )
    return 0
  }
  if (identityInfo.mode === 'certificate' && !identityInfo.installedMatch) {
    throw new Error(
      `Signing identity "${identityInfo.identity}" was not found in "security find-identity -v -p codesigning".`
    )
  }
  if (options.install) {
    assertAppNotRunning(channelConfig.installAppPath, readRunningProcessesOutput())
  }
  if (!options.skipTests) {
    console.log('[personal-build] Running quick regression unit tests...')
    runChecked('pnpm', ['run', 'build:packages'], { cwd: REPO_ROOT })
    runChecked(
      process.execPath,
      ['config/scripts/native-build/node-addons/ensure-native-runtime.mjs', '--runtime=node'],
      { cwd: REPO_ROOT }
    )
    runChecked(
      'pnpm',
      ['exec', 'vitest', 'run', '--config', 'config/vitest.config.ts', ...QUICK_REGRESSION_TESTS],
      { cwd: REPO_ROOT }
    )
  }
  const buildEnv = mergeEnv(process.env, plan.builderEnv)
  runChecked('pnpm', ['run', 'build:desktop'], { cwd: REPO_ROOT, env: buildEnv })
  for (const helperArgs of buildMacNativeHelperArgs(channelConfig)) {
    runChecked(process.execPath, helperArgs, { cwd: REPO_ROOT, env: buildEnv })
  }
  buildMenuBarApp(buildMacMenuBarOptions(channelConfig))
  runChecked('pnpm', ['run', 'ensure:electron-runtime'], { cwd: REPO_ROOT, env: buildEnv })
  const packStartedAt = performance.now()
  runChecked(
    'pnpm',
    [
      'exec',
      'electron-builder',
      '--config',
      'config/electron-builder.config.cjs',
      '--mac',
      'dmg',
      `--${targetArch}`
    ],
    { cwd: REPO_ROOT, env: buildEnv }
  )
  console.log(
    `[personal-build] electron-builder packaging + signing finished in ${formatElapsedSeconds(packStartedAt)}.`
  )
  if (identityInfo.mode === 'ad-hoc') {
    signAdHocOuterApp(plan.distAppPath, REPO_ROOT)
  }
  verifyPackagedApp(plan.distAppPath, REPO_ROOT)
  if (options.install) {
    installBundle(plan.distAppPath, channelConfig)
    verifyPackagedApp(channelConfig.installAppPath, REPO_ROOT)
  } else {
    console.log('[personal-build] Build complete. Deploy with minimal downtime via:')
    console.log(
      `  node scripts/personal-build-mac.mjs --channel ${channelConfig.channel} --install-only`
    )
    console.log(`  App: ${plan.distAppPath}`)
    console.log(`  DMG: ${plan.distDmgPath}`)
  }
  console.log(`[personal-build] Total elapsed: ${formatElapsedSeconds(startedAt)}.`)
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(`[personal-build] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
