#!/usr/bin/env node
// One-click local macOS build, signing, isolated dev / backed-up prod install, and rollback script.

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createLocalBuildVersion } from '../config/scripts/desktop-distribution/macos/build-mac-local.mjs'

export const DEFAULT_SIGN_IDENTITY = 'Orca Personal Local Sign'
export const APPLICATIONS_DIR = '/Applications'

export const QUICK_REGRESSION_TESTS = [
  'src/main/updater/local-build-auto-update-policy.test.ts',
  'src/main/startup/profile-startup/personal-dev-user-data.test.ts',
  'src/main/bots/bot-home.test.ts',
  'src/main/bots/bot-preamble.test.ts',
  'src/cli/runtime/profile/metadata.test.ts',
  'tests/tools/personal-build-mac.test.mjs',
  'src/shared/plane/plane-issue-url.test.ts',
  'src/main/plane/plane-api-client.test.ts',
  'src/main/plane/plane-trigger-checker.test.ts',
  'src/cli/plane/plane.test.ts'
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
    '  --install                  Install built .app into /Applications/ (default: dist/ only)',
    '  --rollback                 Prod only: restore /Applications/Orca.prev.app -> /Applications/Orca.app',
    `  --sign-identity "<name>"   Signing identity (env ORCA_PERSONAL_SIGN_IDENTITY -> "${DEFAULT_SIGN_IDENTITY}" -> "-")`,
    '  --skip-tests               Skip quick regression unit tests before building',
    '  --dry-run                  Print build/signing/install plan and exit without writing',
    '  -h, --help                 Show this help message / 显示帮助说明',
    '',
    'Examples / 示例:',
    '  node scripts/personal-build-mac.mjs --channel dev --dry-run',
    '  node scripts/personal-build-mac.mjs --channel dev --install',
    '  node scripts/personal-build-mac.mjs --channel prod --install',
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
    options.rollback || options.install ? channelConfig.installAppPath : distAppPath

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
    `Build single-arch macOS native helpers (bundleId=${channelConfig.appId}, computerUse=${channelConfig.computerUseBundleId})`,
    'Ensure Electron native runtime (pnpm run ensure:electron-runtime)',
    `Package macOS ${targetArch} bundle & DMG via electron-builder (appId=${channelConfig.appId}, productName="${channelConfig.productName}", version=${buildIdentity.version})`,
    identityInfo.mode === 'certificate'
      ? `Verify Keychain certificate signature ("${identityInfo.identity}")`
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
      : []),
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

function mergeEnv(baseEnv, overrides) {
  const next = { ...baseEnv }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null || value === undefined) {
      delete next[key]
    } else {
      next[key] = value
    }
  }
  return next
}

function runChecked(command, args, { cwd = REPO_ROOT, env = process.env } = {}) {
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' })
  if (result.error) {
    throw result.error
  }
  if (result.signal) {
    throw new Error(`${command} terminated by signal ${result.signal}`)
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited with status ${result.status}`)
  }
}

function signAdHocOuterApp(appPath, repoRoot) {
  const entitlements = join(repoRoot, 'resources', 'build', 'entitlements.mac.plist')
  const frameworksDir = join(appPath, 'Contents', 'Frameworks')
  if (existsSync(frameworksDir)) {
    for (const entry of readdirSync(frameworksDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.includes('Helper') && entry.name.endsWith('.app')) {
        runChecked('codesign', [
          '--force',
          '--sign',
          '-',
          '--entitlements',
          entitlements,
          join(frameworksDir, entry.name)
        ])
      }
    }
  }
  // Omit --deep so nested Orca Agents.app and Orca Computer Use.app keep their signatures & entitlements.
  runChecked('codesign', ['--force', '--sign', '-', '--entitlements', entitlements, appPath])
}

function verifyPackagedApp(appPath) {
  console.log(`[personal-build] Verifying code signature: ${appPath}`)
  runChecked('codesign', ['--verify', '--strict', appPath])
  const cliPath = join(appPath, 'Contents', 'Resources', 'bin', 'orca')
  console.log(`[personal-build] Smoke testing packaged CLI: ${cliPath} plane --help`)
  const probe = spawnSync(cliPath, ['plane', '--help'], {
    env: mergeEnv(process.env, { ORCA_CLI_COMMAND: null, ORCA_USER_DATA_PATH: null }),
    encoding: 'utf8'
  })
  if (probe.error || probe.status !== 0) {
    throw new Error(
      `Packaged CLI smoke test failed (${probe.status ?? 'error'}): ${probe.stderr || probe.error?.message || ''}`
    )
  }
  if (!probe.stdout.includes('orca plane')) {
    throw new Error(`Unexpected CLI smoke test output from ${cliPath} plane --help`)
  }
  console.log('[personal-build] CLI smoke test passed.')
}

function swapBundleAtomically(sourceAppPath, targetAppPath, { copySource }) {
  const parentDir = dirname(targetAppPath)
  const baseName = targetAppPath.slice(parentDir.length + 1)
  const stagingPath = copySource
    ? join(parentDir, `.${baseName}.staging.${process.pid}`)
    : sourceAppPath
  const displacedPath = join(parentDir, `.${baseName}.old.${process.pid}`)
  rmSync(displacedPath, { recursive: true, force: true })
  if (copySource) {
    rmSync(stagingPath, { recursive: true, force: true })
  }
  try {
    if (copySource) {
      runChecked('ditto', [sourceAppPath, stagingPath])
      runChecked('codesign', ['--verify', '--strict', stagingPath])
    }
    const hadTarget = existsSync(targetAppPath)
    if (hadTarget) {
      renameSync(targetAppPath, displacedPath)
    }
    try {
      renameSync(stagingPath, targetAppPath)
    } catch (swapError) {
      if (hadTarget && existsSync(displacedPath) && !existsSync(targetAppPath)) {
        renameSync(displacedPath, targetAppPath)
      }
      throw swapError
    }
    rmSync(displacedPath, { recursive: true, force: true })
  } finally {
    if (copySource) {
      rmSync(stagingPath, { recursive: true, force: true })
    }
  }
}

function installBundle(distAppPath, channelConfig) {
  assertAppNotRunning(channelConfig.installAppPath, readRunningProcessesOutput())
  if (channelConfig.backupAppPath && existsSync(channelConfig.installAppPath)) {
    console.log(
      `[personal-build] Backing up ${channelConfig.installAppPath} -> ${channelConfig.backupAppPath}`
    )
    swapBundleAtomically(channelConfig.installAppPath, channelConfig.backupAppPath, {
      copySource: true
    })
  }
  console.log(`[personal-build] Installing ${distAppPath} -> ${channelConfig.installAppPath}`)
  swapBundleAtomically(distAppPath, channelConfig.installAppPath, { copySource: true })
}

function rollbackProdBundle(channelConfig) {
  assertProdRollbackReady({
    installAppPath: channelConfig.installAppPath,
    backupAppPath: channelConfig.backupAppPath,
    backupExists: existsSync(channelConfig.backupAppPath),
    psOutput: readRunningProcessesOutput()
  })
  swapBundleAtomically(channelConfig.backupAppPath, channelConfig.installAppPath, {
    copySource: false
  })
  console.log(
    `[personal-build] Rolled back ${channelConfig.backupAppPath} -> ${channelConfig.installAppPath}`
  )
  verifyPackagedApp(channelConfig.installAppPath)
}

function printPlan(plan) {
  const rows = [
    ['mode', plan.mode],
    ['channel', plan.channel],
    ['arch', plan.targetArch],
    ...(plan.appId
      ? [
          ['appId', plan.appId],
          ['productName', plan.productName],
          ['userData', `~/Library/Application Support/${plan.userDataDirName}`],
          ['version', plan.version],
          ['signing', `${plan.signing.identity} (${plan.signing.mode}, ${plan.signing.source})`],
          ['dist .app', plan.distAppPath],
          ['dist .dmg', plan.distDmgPath]
        ]
      : []),
    ...(plan.installAppPath ? [['install to', plan.installAppPath]] : []),
    ...(plan.backupAppPath ? [['backup path', plan.backupAppPath]] : [])
  ]
  console.log('[personal-build] Execution plan:')
  for (const [label, value] of rows) {
    console.log(`  ${`${label}:`.padEnd(13)} ${value}`)
  }
  console.log('  steps:')
  for (const [index, step] of plan.steps.entries()) {
    console.log(`    ${index + 1}. ${step}`)
  }
  if (plan.signing?.hint) {
    console.log(`\n${plan.signing.hint}`)
  }
}

export function main(argv = process.argv.slice(2), env = process.env) {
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
  const identityInfo = resolveSigningIdentity({
    explicitIdentity: options.signIdentity,
    securityOutput: process.platform === 'darwin' ? readInstalledCodesigningOutput() : ''
  })
  const plan = buildPersonalMacPlan({
    options,
    channelConfig,
    identityInfo,
    buildIdentity: readCurrentBuildIdentity(REPO_ROOT),
    targetArch,
    repoRoot: REPO_ROOT
  })
  printPlan(plan)
  if (options.dryRun) {
    return 0
  }
  if (options.rollback) {
    rollbackProdBundle(channelConfig)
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
    runChecked('pnpm', ['run', 'build:packages'])
    runChecked(process.execPath, [
      'config/scripts/native-build/node-addons/ensure-native-runtime.mjs',
      '--runtime=node'
    ])
    runChecked('pnpm', [
      'exec',
      'vitest',
      'run',
      '--config',
      'config/vitest.config.ts',
      ...QUICK_REGRESSION_TESTS
    ])
  }
  const buildEnv = mergeEnv(process.env, plan.builderEnv)
  runChecked('pnpm', ['run', 'build:desktop'], { env: buildEnv })
  for (const helperArgs of [
    ['config/scripts/native-build/macos/build-computer-macos.mjs', '--single-arch'],
    ['config/scripts/native-build/macos/build-keyboard-layout-macos.mjs', '--single-arch'],
    [
      'config/scripts/native-build/macos/build-notification-status-macos.mjs',
      '--single-arch',
      '--bundle-id',
      channelConfig.appId
    ],
    ['config/scripts/native-build/macos/build-process-footprint-macos.mjs', '--single-arch']
  ]) {
    runChecked(process.execPath, helperArgs, { env: buildEnv })
  }
  runChecked('pnpm', ['run', 'ensure:electron-runtime'], { env: buildEnv })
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
    { env: buildEnv }
  )
  if (identityInfo.mode === 'ad-hoc') {
    signAdHocOuterApp(plan.distAppPath, REPO_ROOT)
  }
  verifyPackagedApp(plan.distAppPath)
  if (options.install) {
    installBundle(plan.distAppPath, channelConfig)
    verifyPackagedApp(channelConfig.installAppPath)
  } else {
    console.log(`[personal-build] Build complete (pass --install to deploy):`)
    console.log(`  App: ${plan.distAppPath}`)
    console.log(`  DMG: ${plan.distDmgPath}`)
  }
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
