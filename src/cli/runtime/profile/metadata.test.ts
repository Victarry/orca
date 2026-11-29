import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PERSONAL_DEV_APP_ID,
  PERSONAL_DEV_USER_DATA_DIR_NAME
} from '../../../shared/app-lifecycle/identity/personal-dev-identity'
import {
  getDefaultUserDataPath,
  getPlatformUserDataPath,
  resolveDefaultUserDataDirName
} from './metadata'

const tempDirs: string[] = []
const originalOrcaUserDataPath = process.env.ORCA_USER_DATA_PATH

function createFakePackagedCliRuntime(packageJson: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), 'orca-cli-meta-'))
  tempDirs.push(root)
  const cliDir = join(root, 'cli')
  mkdirSync(cliDir, { recursive: true })
  writeFileSync(join(root, 'package.json'), `${JSON.stringify(packageJson, null, 2)}\n`, 'utf8')
  return cliDir
}

afterEach(() => {
  if (originalOrcaUserDataPath === undefined) {
    delete process.env.ORCA_USER_DATA_PATH
  } else {
    process.env.ORCA_USER_DATA_PATH = originalOrcaUserDataPath
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('CLI profile metadata userData resolution', () => {
  it('defaults to standard orca profile for production builds', () => {
    delete process.env.ORCA_USER_DATA_PATH
    const cliRuntimeDir = createFakePackagedCliRuntime({ name: 'orca', version: '1.4.274' })

    expect(
      resolveDefaultUserDataDirName({
        cliRuntimeDir,
        argvScriptPath:
          '/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/cli/index.js',
        execPath: '/Applications/Orca.app/Contents/MacOS/Orca'
      })
    ).toBe('orca')
    expect(
      getDefaultUserDataPath('darwin', '/Users/tester', {
        cliRuntimeDir,
        argvScriptPath:
          '/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/cli/index.js',
        execPath: '/Applications/Orca.app/Contents/MacOS/Orca'
      })
    ).toBe(join('/Users/tester', 'Library', 'Application Support', 'orca'))
  })

  it('resolves orca-plane-dev from stamped packaged CLI metadata', () => {
    delete process.env.ORCA_USER_DATA_PATH
    const cliRuntimeDir = createFakePackagedCliRuntime({
      name: 'orca',
      version: '1.4.273-local.123.abc',
      orcaAppId: PERSONAL_DEV_APP_ID,
      orcaUserDataDirName: PERSONAL_DEV_USER_DATA_DIR_NAME
    })

    expect(
      getPlatformUserDataPath('darwin', '/Users/tester', {
        cliRuntimeDir,
        argvScriptPath: '/custom/location/out/cli/index.js',
        execPath: '/usr/local/bin/node'
      })
    ).toBe(join('/Users/tester', 'Library', 'Application Support', 'orca-plane-dev'))
  })

  it('falls back to detecting Orca Plane Dev.app bundle path when metadata is absent', () => {
    delete process.env.ORCA_USER_DATA_PATH
    const cliRuntimeDir = createFakePackagedCliRuntime({ name: 'orca', version: '1.4.273' })

    expect(
      getPlatformUserDataPath('darwin', '/Users/tester', {
        cliRuntimeDir,
        argvScriptPath:
          '/Applications/Orca Plane Dev.app/Contents/Resources/app.asar.unpacked/out/cli/index.js',
        execPath:
          '/Applications/Orca Plane Dev.app/Contents/Helpers/Orca Agents.app/Contents/MacOS/Orca Agents'
      })
    ).toBe(join('/Users/tester', 'Library', 'Application Support', 'orca-plane-dev'))
  })

  it('always gives explicit ORCA_USER_DATA_PATH priority over packaged defaults', () => {
    process.env.ORCA_USER_DATA_PATH = '/tmp/explicit-orca-profile'
    const cliRuntimeDir = createFakePackagedCliRuntime({
      name: 'orca',
      version: '1.4.273-local.123.abc',
      orcaAppId: PERSONAL_DEV_APP_ID,
      orcaUserDataDirName: PERSONAL_DEV_USER_DATA_DIR_NAME
    })

    expect(getDefaultUserDataPath('darwin', '/Users/tester', { cliRuntimeDir })).toBe(
      '/tmp/explicit-orca-profile'
    )
  })
})
