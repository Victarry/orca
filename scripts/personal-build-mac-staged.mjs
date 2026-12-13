// Staged bundle preflight validation, atomic installation, verification, and plan formatting for personal-build-mac.mjs.

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const RETRYABLE_REMOVE_ERROR_CODES = new Set(['ENOTEMPTY', 'EBUSY', 'EPERM'])

function sleepSync(ms) {
  if (ms > 0) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  }
}

function getErrorCode(error) {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : null
}

function formatRemovalFailure(error, rmResult, stillExists) {
  if (rmResult) {
    if (rmResult.error) {
      return `/bin/rm -rf failed (${rmResult.error.message})`
    }
    if (rmResult.status !== 0) {
      const detail = rmResult.stderr?.trim() || `exit status ${rmResult.status}`
      return `/bin/rm -rf failed (${detail})`
    }
    if (stillExists) {
      return '/bin/rm -rf exited 0 but path still exists'
    }
  }
  if (error) {
    return error instanceof Error ? error.message : String(error)
  }
  return stillExists ? 'path still exists after removal' : 'unknown removal error'
}

export function removeAppPathRobustly(
  targetPath,
  {
    bestEffort = false,
    rmRetries = 5,
    rmRetryDelayMs = 200,
    fallbackAttempts = 3,
    fallbackDelayMs = 250,
    platform = process.platform,
    deps = {}
  } = {}
) {
  const {
    existsSync: checkExists = existsSync,
    rmSync: removeSync = rmSync,
    spawnSync: runSpawn = spawnSync,
    sleep = sleepSync,
    warn = console.warn
  } = deps

  if (!checkExists(targetPath)) {
    return { removed: true, usedFallback: false, warning: null }
  }

  let primaryError = null
  try {
    removeSync(targetPath, {
      recursive: true,
      force: true,
      maxRetries: rmRetries,
      retryDelay: rmRetryDelayMs
    })
  } catch (error) {
    primaryError = error
  }

  if (!primaryError && !checkExists(targetPath)) {
    return { removed: true, usedFallback: false, warning: null }
  }

  const errorCode = getErrorCode(primaryError)
  const shouldUsePosixFallback =
    platform !== 'win32' && (!primaryError || RETRYABLE_REMOVE_ERROR_CODES.has(errorCode))

  let lastRmResult = null
  if (shouldUsePosixFallback) {
    for (let attempt = 1; attempt <= fallbackAttempts; attempt += 1) {
      if (!checkExists(targetPath)) {
        return { removed: true, usedFallback: true, warning: null }
      }
      lastRmResult = runSpawn('/bin/rm', ['-rf', '--', targetPath], { encoding: 'utf8' })
      if (!lastRmResult.error && lastRmResult.status === 0 && !checkExists(targetPath)) {
        return { removed: true, usedFallback: true, warning: null }
      }
      if (attempt < fallbackAttempts) {
        sleep(fallbackDelayMs * attempt)
      }
    }
  }

  const stillExists = checkExists(targetPath)
  const reason = formatRemovalFailure(primaryError, lastRmResult, stillExists)
  if (bestEffort) {
    const warning =
      `[personal-build] WARNING: Could not remove displaced temporary bundle ${targetPath} (${reason}). ` +
      `Continuing because the atomic swap already succeeded; remove it manually later with: rm -rf "${targetPath}"`
    warn(warning)
    return { removed: false, usedFallback: shouldUsePosixFallback, warning }
  }

  throw new Error(
    `Failed to remove ${targetPath}: ${reason}`,
    primaryError ? { cause: primaryError } : undefined
  )
}

export function mergeEnv(baseEnv, overrides) {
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

export function runChecked(command, args, { cwd, env = process.env } = {}) {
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

export function formatElapsedSeconds(startedAtMs) {
  return `${((performance.now() - startedAtMs) / 1000).toFixed(1)}s`
}

function readPlistJson(plistPath) {
  if (!existsSync(plistPath)) {
    return null
  }
  const result = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath], {
    encoding: 'utf8'
  })
  if (result.error || result.status !== 0) {
    return null
  }
  try {
    return JSON.parse(result.stdout)
  } catch {
    return null
  }
}

export function inspectStagedBundle(distAppPath) {
  const appExists = existsSync(distAppPath)
  if (!appExists) {
    return {
      appExists: false,
      infoPlist: null,
      compatibilityMetadata: null,
      compatibilityError: null
    }
  }
  const infoPlist = readPlistJson(join(distAppPath, 'Contents', 'Info.plist'))
  const compatibilityPath = join(distAppPath, 'Contents', 'Resources', 'orca-local-build.json')
  if (!existsSync(compatibilityPath)) {
    return {
      appExists: true,
      infoPlist,
      compatibilityMetadata: null,
      compatibilityError: 'file not found'
    }
  }
  try {
    const compatibilityMetadata = JSON.parse(readFileSync(compatibilityPath, 'utf8'))
    return {
      appExists: true,
      infoPlist,
      compatibilityMetadata,
      compatibilityError: null
    }
  } catch (error) {
    return {
      appExists: true,
      infoPlist,
      compatibilityMetadata: null,
      compatibilityError: error instanceof Error ? error.message : String(error)
    }
  }
}

export function validateStagedBundleMetadata({
  distAppPath,
  channelConfig,
  targetArch,
  expectedCommit,
  allowCommitMismatch = false,
  appExists,
  infoPlist,
  compatibilityMetadata,
  compatibilityError = null
}) {
  if (!appExists) {
    throw new Error(
      `Staged bundle not found at ${distAppPath}. ` +
        `Build it first with: node scripts/personal-build-mac.mjs --channel ${channelConfig.channel}`
    )
  }
  const bundleId =
    typeof infoPlist?.CFBundleIdentifier === 'string' ? infoPlist.CFBundleIdentifier.trim() : ''
  if (!bundleId) {
    throw new Error(
      `Staged bundle is missing a readable Contents/Info.plist CFBundleIdentifier at ${distAppPath}.`
    )
  }
  if (bundleId !== channelConfig.appId) {
    throw new Error(
      `Bundle ID mismatch for --channel ${channelConfig.channel}: expected "${channelConfig.appId}", ` +
        `found "${bundleId}" at ${distAppPath}. Refusing to install a mismatched channel bundle.`
    )
  }
  if (compatibilityError || !compatibilityMetadata || typeof compatibilityMetadata !== 'object') {
    const detail = compatibilityError ? ` (${String(compatibilityError)})` : ''
    throw new Error(
      `Staged bundle is missing valid Contents/Resources/orca-local-build.json at ${distAppPath}${detail}. ` +
        `Rebuild with: node scripts/personal-build-mac.mjs --channel ${channelConfig.channel}`
    )
  }
  if (compatibilityMetadata.platform !== 'darwin') {
    throw new Error(
      `Staged bundle platform mismatch at ${distAppPath}: expected "darwin", ` +
        `found "${compatibilityMetadata.platform ?? 'unknown'}".`
    )
  }
  if (compatibilityMetadata.architecture !== targetArch) {
    throw new Error(
      `Staged bundle architecture mismatch at ${distAppPath}: expected "${targetArch}", ` +
        `found "${compatibilityMetadata.architecture ?? 'unknown'}".`
    )
  }
  const metadataAppId =
    typeof compatibilityMetadata.appId === 'string' ? compatibilityMetadata.appId.trim() : null
  if (channelConfig.personalDev) {
    if (metadataAppId !== channelConfig.appId) {
      throw new Error(
        `Staged bundle metadata channel mismatch for dev: expected orca-local-build.json ` +
          `appId="${channelConfig.appId}", found "${metadataAppId ?? '<absent>'}".`
      )
    }
  } else if (metadataAppId && metadataAppId !== channelConfig.appId) {
    throw new Error(
      `Staged bundle metadata channel mismatch for prod: found orca-local-build.json ` +
        `appId="${metadataAppId}". Refusing to install a non-prod bundle into ${channelConfig.installAppPath}.`
    )
  }
  const stagedCommit =
    typeof compatibilityMetadata.commit === 'string' ? compatibilityMetadata.commit.trim() : ''
  if (!stagedCommit) {
    throw new Error(
      `Staged bundle Contents/Resources/orca-local-build.json is missing commit metadata at ${distAppPath}.`
    )
  }
  const version =
    typeof compatibilityMetadata.version === 'string' && compatibilityMetadata.version.trim()
      ? compatibilityMetadata.version.trim()
      : (infoPlist.CFBundleShortVersionString ?? 'unknown')
  const commitMatches = !expectedCommit || stagedCommit === expectedCommit
  if (!commitMatches && !allowCommitMismatch) {
    throw new Error(
      `Staged bundle commit mismatch: ${distAppPath} was built from commit ${stagedCommit} ` +
        `(version ${version}), but current HEAD is ${expectedCommit}. ` +
        `Rebuild with "node scripts/personal-build-mac.mjs --channel ${channelConfig.channel}" ` +
        'or re-run with --allow-commit-mismatch.'
    )
  }
  return {
    bundleId,
    version,
    commit: stagedCommit,
    commitMatches
  }
}

export function verifyStagedBundleReady({
  distAppPath,
  channelConfig,
  targetArch,
  expectedCommit,
  allowCommitMismatch,
  cwd
}) {
  const inspection = inspectStagedBundle(distAppPath)
  const validated = validateStagedBundleMetadata({
    distAppPath,
    channelConfig,
    targetArch,
    expectedCommit,
    allowCommitMismatch,
    ...inspection
  })
  if (!validated.commitMatches) {
    console.warn(
      `[personal-build] WARNING: Installing staged bundle from commit ${validated.commit} ` +
        `while current HEAD is ${expectedCommit} (--allow-commit-mismatch).`
    )
  }
  console.log(
    `[personal-build] Staged bundle metadata OK: bundleId=${validated.bundleId}, version=${validated.version}, commit=${validated.commit}`
  )
  console.log(`[personal-build] Deep-verifying staged code signature: ${distAppPath}`)
  runChecked('codesign', ['--verify', '--deep', '--strict', distAppPath], { cwd })
  return validated
}

export function signAdHocOuterApp(appPath, repoRoot) {
  const entitlements = join(repoRoot, 'resources', 'build', 'entitlements.mac.plist')
  const frameworksDir = join(appPath, 'Contents', 'Frameworks')
  if (existsSync(frameworksDir)) {
    for (const entry of readdirSync(frameworksDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.includes('Helper') && entry.name.endsWith('.app')) {
        runChecked(
          'codesign',
          [
            '--force',
            '--sign',
            '-',
            '--entitlements',
            entitlements,
            join(frameworksDir, entry.name)
          ],
          { cwd: repoRoot }
        )
      }
    }
  }
  // Omit --deep so nested Orca Agents.app and Orca Computer Use.app keep their signatures & entitlements.
  runChecked('codesign', ['--force', '--sign', '-', '--entitlements', entitlements, appPath], {
    cwd: repoRoot
  })
}

export function verifyPackagedApp(appPath, cwd) {
  console.log(`[personal-build] Verifying code signature: ${appPath}`)
  runChecked('codesign', ['--verify', '--strict', appPath], { cwd })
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

export function swapBundleAtomically(sourceAppPath, targetAppPath, { copySource, cwd, deps = {} }) {
  const {
    existsSync: checkExists = existsSync,
    renameSync: moveSync = renameSync,
    runChecked: execChecked = runChecked,
    removePath = (target, options) => removeAppPathRobustly(target, options)
  } = deps
  const parentDir = dirname(targetAppPath)
  const baseName = basename(targetAppPath)
  const stagingPath = copySource
    ? join(parentDir, `.${baseName}.staging.${process.pid}`)
    : sourceAppPath
  const displacedPath = join(parentDir, `.${baseName}.old.${process.pid}`)
  removePath(displacedPath, { bestEffort: false })
  if (copySource) {
    removePath(stagingPath, { bestEffort: false })
  }
  try {
    if (copySource) {
      execChecked('ditto', [sourceAppPath, stagingPath], { cwd })
      execChecked('codesign', ['--verify', '--strict', stagingPath], { cwd })
    }
    const hadTarget = checkExists(targetAppPath)
    if (hadTarget) {
      moveSync(targetAppPath, displacedPath)
    }
    try {
      moveSync(stagingPath, targetAppPath)
    } catch (swapError) {
      if (hadTarget && checkExists(displacedPath) && !checkExists(targetAppPath)) {
        moveSync(displacedPath, targetAppPath)
      }
      throw swapError
    }
    if (hadTarget) {
      removePath(displacedPath, { bestEffort: true })
    }
  } finally {
    if (copySource && checkExists(stagingPath)) {
      removePath(stagingPath, { bestEffort: true })
    }
  }
}

export function printPlan(plan, stagedInspection = null) {
  const rows = [
    ['mode', plan.mode],
    ['channel', plan.channel],
    ['arch', plan.targetArch],
    ...(plan.appId
      ? [
          ['appId', plan.appId],
          ['productName', plan.productName],
          ['userData', `~/Library/Application Support/${plan.userDataDirName}`]
        ]
      : []),
    ...(plan.mode === 'install-only'
      ? [
          ['HEAD commit', plan.commit],
          ['staged .app', plan.distAppPath],
          ...(stagedInspection
            ? [
                [
                  'staged state',
                  stagedInspection.appExists
                    ? `present (bundleId=${stagedInspection.infoPlist?.CFBundleIdentifier ?? 'unknown'}, commit=${stagedInspection.compatibilityMetadata?.commit ?? 'unknown'}, version=${stagedInspection.compatibilityMetadata?.version ?? 'unknown'})`
                    : `not built yet (run Step 1: node scripts/personal-build-mac.mjs --channel ${plan.channel})`
                ]
              ]
            : [])
        ]
      : plan.appId
        ? [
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
