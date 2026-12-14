import { access, chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import type * as profileStoragePaths from '../orca-profiles/profile-storage-paths'
import {
  observeStructuredAgentLaunch,
  type LaunchEnvironmentSettings
} from '../runtime/agent-session/launch/structured-agent-launch-support'
import type * as launchSupport from '../runtime/agent-session/launch/structured-agent-launch-support'
import { eraseRpcMethods, type RpcContext } from '../runtime/rpc/core'
import { noteAgyLoginChanged } from './antigravity-chat-route'
import { ORCA_ANTIGRAVITY_STORE_OWNER_ENV } from './antigravity-external-store'
import { antigravityHostAccountHome, forgetAntigravityHostAcpChecks } from './antigravity-host-acp'
import {
  RECODE_ACCOUNT_UNVERIFIED_MESSAGE,
  setAntigravityHostSettingsReader
} from './antigravity-host-store-owner'
import { antigravitySessionSlotDir } from './antigravity-session-store'
import {
  isRecodeAntigravityCommandLaunch,
  RECODE_ACCOUNT_MANAGED_MESSAGE
} from './antigravity-store-resolution'
import { findAntigravitySessionTranscript } from './antigravity-transcript-import'
import { findAntigravityTranscriptSource } from './antigravity-transcript-source-discovery'
import type * as nativeAccountHost from './native-account-host'
import { prepareAntigravityAccountForTerminalLaunch } from './native-account-launch'
import { AntigravityAccountService } from './native-account-service'
import { credential, harness } from './native-account-test-fixtures'

const tempRoots: string[] = []
const profileUserDataOverride = vi.hoisted((): { path: string | null } => ({ path: null }))
const hostLaunchEnvOverride = vi.hoisted((): { env: Record<string, string> | null } => ({
  env: null
}))
const mockedHostAccountService = vi.hoisted((): { service: AntigravityAccountService | null } => ({
  service: null
}))

vi.mock('../orca-profiles/profile-storage-paths', async (importOriginal) => {
  const original = await importOriginal<typeof profileStoragePaths>()
  return {
    ...original,
    getProfileUserDataPath: () => profileUserDataOverride.path ?? original.getProfileUserDataPath()
  }
})

vi.mock(
  '../runtime/agent-session/launch/structured-agent-launch-support',
  async (importOriginal) => {
    const original = await importOriginal<typeof launchSupport>()
    return {
      ...original,
      resolveHostStructuredAgentLaunchEnvironment: async (
        ...args: Parameters<typeof launchSupport.resolveHostStructuredAgentLaunchEnvironment>
      ) =>
        hostLaunchEnvOverride.env ?? original.resolveHostStructuredAgentLaunchEnvironment(...args)
    }
  }
)

vi.mock('./native-account-host', async (importOriginal) => {
  const original = await importOriginal<typeof nativeAccountHost>()
  return {
    ...original,
    getAntigravityAccountService: async (target: {
      runtime: 'host' | 'wsl'
      wslDistro?: string | null
    }) =>
      target.runtime === 'host' && mockedHostAccountService.service
        ? mockedHostAccountService.service
        : original.getAntigravityAccountService(target)
  }
})

const { ANTIGRAVITY_ACCOUNT_METHODS } =
  await import('../runtime/rpc/methods/accounts/antigravity-accounts')

type VersionEnvEntry = {
  args: string[]
  RECODE_HOME: string | null
  ORCA_ANTIGRAVITY_STORE_OWNER: string | null
}

async function readVersionEnvEntries(logFile: string): Promise<VersionEnvEntry[]> {
  const raw = (await readFile(logFile, 'utf8')).trim()
  if (!raw) {
    return []
  }
  return raw.split('\n').map((line) => {
    const parsed: unknown = JSON.parse(line)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`unexpected version log entry: ${line}`)
    }
    const rawArgs = Reflect.get(parsed, 'args')
    const args = Array.isArray(rawArgs)
      ? rawArgs.filter((v): v is string => typeof v === 'string')
      : []
    const readNullable = (key: string): string | null => {
      const value = Reflect.get(parsed, key)
      return typeof value === 'string' ? value : null
    }
    return {
      args,
      RECODE_HOME: readNullable('RECODE_HOME'),
      ORCA_ANTIGRAVITY_STORE_OWNER: readNullable('ORCA_ANTIGRAVITY_STORE_OWNER')
    }
  })
}

function buildVersionLoggingFakeRecodeScript(logFile: string): string {
  return `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args[0] !== 'agy') process.exit(2)
const agyArgs = args.slice(1)
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({
  args: agyArgs,
  RECODE_HOME: process.env.RECODE_HOME ?? null,
  ORCA_ANTIGRAVITY_STORE_OWNER: process.env.ORCA_ANTIGRAVITY_STORE_OWNER ?? null
}) + '\\n')
if (agyArgs.includes('--version')) {
  process.stdout.write('1.5.17\\n')
  process.exit(0)
}
process.exit(0)
`
}

async function createR3Fixture(options?: { customRecodeHome?: string; omitWrapper?: boolean }) {
  const root = await mkdtemp(join(tmpdir(), 'orca-r3-fix-'))
  tempRoots.push(root)
  const homeDir = join(root, 'home')
  const plainHomeDir = join(root, 'plain-home')
  const dataDir = join(root, 'orca-data')
  const recodeHome = options?.customRecodeHome ?? join(homeDir, '.recode')
  const wrapperBinDir = join(homeDir, '.local', 'bin')
  const nativeBinDir = join(root, 'native-bin')
  const emptyBinDir = join(root, 'empty-bin')
  const envLogFile = join(root, 'version-env.jsonl')
  const harnessGeminiDir = join(recodeHome, 'harnesses', 'agy', 'home', '.gemini')
  const canonicalAppDataDir = join(harnessGeminiDir, 'antigravity-cli')
  await Promise.all([
    mkdir(join(canonicalAppDataDir, 'conversations'), { recursive: true }),
    mkdir(join(canonicalAppDataDir, 'brain'), { recursive: true }),
    mkdir(join(plainHomeDir, '.gemini', 'antigravity-cli', 'brain'), { recursive: true }),
    mkdir(wrapperBinDir, { recursive: true }),
    mkdir(nativeBinDir, { recursive: true }),
    mkdir(emptyBinDir, { recursive: true }),
    mkdir(dataDir, { recursive: true })
  ])
  await symlink(harnessGeminiDir, join(homeDir, '.gemini'), 'dir')

  const recodePath = join(wrapperBinDir, 'recode')
  const wrapperAgyPath = join(wrapperBinDir, 'agy')
  if (!options?.omitWrapper) {
    await writeFile(recodePath, buildVersionLoggingFakeRecodeScript(envLogFile), { mode: 0o755 })
    await chmod(recodePath, 0o755)
    await writeFile(wrapperAgyPath, `#!/bin/sh\nexec "${recodePath}" agy "$@"\n`, { mode: 0o755 })
    await chmod(wrapperAgyPath, 0o755)
  }

  const nativeAgyPath = join(nativeBinDir, 'agy')
  await writeFile(
    nativeAgyPath,
    Buffer.concat([Buffer.from('#!/bin/sh\nexit 0\n'), Buffer.from([0, 1, 2])]),
    { mode: 0o755 }
  )
  await chmod(nativeAgyPath, 0o755)

  return {
    root,
    homeDir,
    plainHomeDir,
    dataDir,
    recodeHome,
    wrapperBinDir,
    nativeBinDir,
    emptyBinDir,
    wrapperAgyPath,
    nativeAgyPath,
    canonicalAppDataDir,
    envLogFile
  }
}

function makeAppEnvStub(homeDir: string, dataDir: string, root: string): AppEnvironment {
  return {
    getPath: (name) => (name === 'home' ? homeDir : dataDir),
    getAppPath: () => root,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }
}

function makeLaunchSettings(agentEnv: Record<string, string>): LaunchEnvironmentSettings {
  return {
    agentDefaultEnv: { antigravity: agentEnv },
    nativeChatInheritShellEnvironment: false,
    nativeChatShellEnvironmentVariables: [],
    httpProxyUrl: '',
    httpProxyBypassRules: ''
  }
}

async function fileExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

afterEach(async () => {
  vi.unstubAllEnvs()
  setAntigravityHostSettingsReader(null)
  profileUserDataOverride.path = null
  hostLaunchEnvOverride.env = null
  mockedHostAccountService.service = null
  forgetAntigravityHostAcpChecks()
  noteAgyLoginChanged()
  await Promise.all(
    tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {}))
  )
})

describe.skipIf(process.platform === 'win32')('Antigravity Recode R3 final review fixes', () => {
  it('R3-#1 (P1-A): scrubs RECODE_HOME and OWNER during chat-admission agy --version preflight', async () => {
    // 1. Host RECODE_HOME unset; agentDefaultEnv tries to override RECODE_HOME and spoof OWNER.
    const hostUnset = await createR3Fixture()
    vi.stubEnv('HOME', hostUnset.homeDir)
    vi.stubEnv('PATH', '/usr/bin:/bin:/usr/sbin:/sbin')
    vi.stubEnv('RECODE_HOME', '')
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')

    const unsetSettings = makeLaunchSettings({
      PATH: hostUnset.wrapperBinDir,
      RECODE_HOME: '/r3/agent',
      [ORCA_ANTIGRAVITY_STORE_OWNER_ENV]: 'standard'
    })
    const unsetResult = await observeStructuredAgentLaunch(
      'antigravity',
      async () => hostUnset.root,
      { requireStore: () => ({ getSettings: () => unsetSettings }) },
      false
    )
    expect(unsetResult).toEqual({ status: 'ready', version: '1.5.17' })
    const unsetEntries = await readVersionEnvEntries(hostUnset.envLogFile)
    expect(unsetEntries.length).toBeGreaterThan(0)
    expect(unsetEntries[0]!.args).toContain('--version')
    expect(unsetEntries[0]!.RECODE_HOME).toBeNull()
    expect(unsetEntries[0]!.ORCA_ANTIGRAVITY_STORE_OWNER).toBeNull()

    // 2. Host RECODE_HOME pinned to customRecodeRoot; agentDefaultEnv conflict is pinned back to host value.
    const customRecodeRoot = await mkdtemp(join(tmpdir(), 'orca-r3-custom-recode-'))
    tempRoots.push(customRecodeRoot)
    const hostPinned = await createR3Fixture({ customRecodeHome: customRecodeRoot })
    vi.stubEnv('HOME', hostPinned.homeDir)
    vi.stubEnv('RECODE_HOME', customRecodeRoot)
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')

    const pinnedSettings = makeLaunchSettings({
      PATH: hostPinned.wrapperBinDir,
      RECODE_HOME: '/r3/agent',
      [ORCA_ANTIGRAVITY_STORE_OWNER_ENV]: 'standard'
    })
    const pinnedResult = await observeStructuredAgentLaunch(
      'antigravity',
      async () => hostPinned.root,
      { requireStore: () => ({ getSettings: () => pinnedSettings }) },
      false
    )
    expect(pinnedResult).toEqual({ status: 'ready', version: '1.5.17' })
    const pinnedEntries = await readVersionEnvEntries(hostPinned.envLogFile)
    expect(pinnedEntries.length).toBeGreaterThan(0)
    expect(pinnedEntries[0]!.args).toContain('--version')
    expect(pinnedEntries[0]!.RECODE_HOME).toBe(customRecodeRoot)
    expect(pinnedEntries[0]!.ORCA_ANTIGRAVITY_STORE_OWNER).toBeNull()
  })

  it('R3-#2 (P1-B/C): validates both host credential backend home and missing agy executable before any native read or vault write', async () => {
    // Counterexample A: host backend HOME is Recode harness, agent HOME points to plain dir while PATH points to wrapper.
    const hostA = await createR3Fixture()
    vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
    vi.stubEnv('HOME', hostA.homeDir)
    vi.stubEnv('PATH', '/usr/bin:/bin:/usr/sbin:/sbin')
    vi.stubEnv('RECODE_HOME', '')
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')
    profileUserDataOverride.path = hostA.dataDir

    const tokenFileA = join(hostA.canonicalAppDataDir, 'antigravity-oauth-token')
    await writeFile(tokenFileA, credential('recode-host-secret'), { mode: 0o600 })

    vi.resetModules()
    const [
      { setAppEnvironment },
      { setSecretStore },
      { setAntigravityHostSettingsReader: setFreshSettingsReaderA },
      {
        getAntigravityAccountService: getFreshHostServiceA,
        getAntigravityAccountVaultPath: getVaultPathA
      }
    ] = await Promise.all([
      import('../../shared/app-lifecycle/app-environment'),
      import('../../shared/secure-storage/secret-store'),
      import('./antigravity-host-store-owner'),
      import('./native-account-host')
    ])
    setAppEnvironment(makeAppEnvStub(hostA.homeDir, hostA.dataDir, hostA.root))
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' }),
      encryptString: (v) => Buffer.from(v, 'utf8'),
      decryptString: (b) => b.toString('utf8')
    })

    const mismatchSettings = {
      agentDefaultEnv: {
        antigravity: {
          HOME: hostA.plainHomeDir,
          PATH: hostA.wrapperBinDir
        }
      }
    }
    setFreshSettingsReaderA(() => mismatchSettings)
    setAntigravityHostSettingsReader(() => mismatchSettings)

    const prodServiceA = await getFreshHostServiceA({ runtime: 'host' })
    expect(await prodServiceA.isManagedExternally()).toBe(true)

    mockedHostAccountService.service = prodServiceA
    const addCurrentMethod = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
      (method) => method.name === 'accounts.antigravityAddCurrent'
    )!
    if ('stream' in addCurrentMethod) {
      throw new Error('expected request/response addCurrentMethod')
    }
    const runtimeA = {
      requireStore: () => ({ getSettings: () => mismatchSettings }),
      onAntigravityAccountSwitched: async () => ({})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies requireStore and switch hook for RPC handler test.
    const ctxA: RpcContext = { runtime: runtimeA as never, caller: { kind: 'local-cli' } }
    await expect(addCurrentMethod.handler({ runtime: 'host' }, ctxA)).rejects.toThrow(
      RECODE_ACCOUNT_MANAGED_MESSAGE
    )
    expect(await fileExists(getVaultPathA())).toBe(false)
    setFreshSettingsReaderA(null)

    // Counterexample B: Recode harness home is valid, but agy is temporarily absent from all search paths.
    // SignInStart(changeAccount) MUST fail closed BEFORE listAccounts/addCurrentAccount with 0 native reads & 0 vault writes.
    const hostB = await createR3Fixture({ omitWrapper: true })
    vi.stubEnv('HOME', hostB.homeDir)
    vi.stubEnv('PATH', hostB.emptyBinDir)
    profileUserDataOverride.path = hostB.dataDir
    hostLaunchEnvOverride.env = { HOME: hostB.homeDir, PATH: hostB.emptyBinDir }

    vi.resetModules()
    const [
      { setAppEnvironment: setAppEnvB },
      { setSecretStore: setSecretStoreB },
      { setAntigravityHostSettingsReader: setFreshSettingsReaderB },
      { getAntigravityAccountService: getFreshHostServiceB }
    ] = await Promise.all([
      import('../../shared/app-lifecycle/app-environment'),
      import('../../shared/secure-storage/secret-store'),
      import('./antigravity-host-store-owner'),
      import('./native-account-host')
    ])
    setAppEnvB(makeAppEnvStub(hostB.homeDir, hostB.dataDir, hostB.root))
    setSecretStoreB({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' }),
      encryptString: (v) => Buffer.from(v, 'utf8'),
      decryptString: (b) => b.toString('utf8')
    })
    setFreshSettingsReaderB(() => ({}))
    setAntigravityHostSettingsReader(() => ({}))

    const prodServiceB = await getFreshHostServiceB({ runtime: 'host' })
    expect(await prodServiceB.isManagedExternally()).toBe(true)

    // Also verify with a spied standard service (even if service layer didn't block, runtime gate fails closed before pre-save!).
    const spiedNative = harness(credential('recode-b-secret'))
    const readWithoutPromptSpy = vi.fn(async () => ({ credential: null }))
    spiedNative.backend.readWithoutPrompt = readWithoutPromptSpy
    const storeWriteSpy = vi.spyOn(spiedNative.store, 'write')
    const spiedService = new AntigravityAccountService(
      spiedNative.store,
      spiedNative.backend,
      undefined,
      async (token) => ({
        email: `${token}@example.invalid`,
        subject: token,
        issuer: 'https://accounts.google.com'
      })
    )
    mockedHostAccountService.service = spiedService
    vi.mocked(spiedNative.backend.read).mockClear()
    vi.mocked(spiedNative.backend.write).mockClear()
    readWithoutPromptSpy.mockClear()
    storeWriteSpy.mockClear()

    const signInStart = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
      (method) => method.name === 'accounts.antigravityChatSignInStart'
    )!
    if ('stream' in signInStart) {
      throw new Error('expected request/response signInStart')
    }
    const runtimeB = {
      requireStore: () => ({ getSettings: () => ({}) })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies requireStore for SignInStart fail-closed test.
    const ctxB: RpcContext = { runtime: runtimeB as never, caller: { kind: 'local-cli' } }
    await expect(signInStart.handler({ intent: 'changeAccount' }, ctxB)).rejects.toThrow(
      RECODE_ACCOUNT_UNVERIFIED_MESSAGE
    )
    expect(vi.mocked(spiedNative.backend.read)).not.toHaveBeenCalled()
    expect(readWithoutPromptSpy).not.toHaveBeenCalled()
    expect(vi.mocked(spiedNative.backend.write)).not.toHaveBeenCalled()
    expect(storeWriteSpy).not.toHaveBeenCalled()
    setFreshSettingsReaderB(null)
  })

  it('R3-#3 (P1-B): expands ~/ in terminal PATH overrides and fails closed on ambiguous relative/~other entries', async () => {
    const host = await createR3Fixture()
    vi.stubEnv('RECODE_HOME', '')
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')

    const nativeEnv = { HOME: host.homeDir, PATH: host.nativeBinDir }

    // 1. Leading ~/.local/bin before official native dir resolves wrapper -> Recode (foreign, 0 restore calls).
    expect(
      await isRecodeAntigravityCommandLaunch({
        env: nativeEnv,
        command: `PATH=~/.local/bin:${host.nativeBinDir} agy`
      })
    ).toBe(true)

    const restoreSpy = vi.fn(async () => ({
      accountId: 'saved-acct',
      email: 'saved@example.invalid',
      selected: true
    }))
    // Stub a host account service whose prepareForLaunch spies on any attempted restore.
    const fakeService = { prepareForLaunch: restoreSpy }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow service double verifies 0 restore calls in Recode mode.
    mockedHostAccountService.service = fakeService as never

    const tildeResult = await prepareAntigravityAccountForTerminalLaunch({
      command: `PATH=~/.local/bin:${host.nativeBinDir} agy`,
      env: nativeEnv,
      launchAgent: 'antigravity',
      envIsComplete: true
    })
    expect(tildeResult).toEqual({ foreign: true })
    expect(restoreSpy).not.toHaveBeenCalled()

    // 2. Relative PATH entry (.) or other-user tilde (~other) before native dir fails closed on Recode host.
    for (const cmd of [
      `PATH=.:${host.nativeBinDir} agy`,
      `PATH=./bin:${host.nativeBinDir} agy`,
      `PATH=:${host.nativeBinDir} agy`,
      `PATH=~other/bin:${host.nativeBinDir} agy`,
      `HOME=${host.plainHomeDir} agy`
    ]) {
      expect(
        await prepareAntigravityAccountForTerminalLaunch({
          command: cmd,
          env: nativeEnv,
          launchAgent: 'antigravity',
          envIsComplete: true
        }),
        `expected foreign for: ${cmd}`
      ).toEqual({ foreign: true })
    }
    expect(restoreSpy).not.toHaveBeenCalled()

    // 3. Official native dir BEFORE ~/.local/bin still resolves the official binary -> standard.
    expect(
      await isRecodeAntigravityCommandLaunch({
        env: nativeEnv,
        command: `PATH=${host.nativeBinDir}:~/.local/bin agy`
      })
    ).toBe(false)
  })

  it('R3-#4 (P1-B): keeps an existing Recode-harness chat on canonical history after default PATH switches to official agy', async () => {
    const host = await createR3Fixture()
    vi.stubEnv('PATH', '/usr/bin:/bin:/usr/sbin:/sbin')
    vi.stubEnv('RECODE_HOME', '')
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')
    profileUserDataOverride.path = host.dataDir

    const hostPin = antigravityHostAccountHome(host.homeDir)
    const sessionId = 'chat-r3-existing-recode'
    const convId = 'conv-r3-stable-history'
    const record = agentSessionConversationView(
      agentSessionRecordFixture({
        sessionId,
        provider: 'antigravity',
        accountHome: hostPin,
        launchedAccount: { fence: 2, accountHome: hostPin }
      })
    )

    const canonicalLogs = join(
      host.canonicalAppDataDir,
      'brain',
      convId,
      '.system_generated',
      'logs'
    )
    const slotLogs = join(
      antigravitySessionSlotDir(host.dataDir, sessionId),
      'brain',
      convId,
      '.system_generated',
      'logs'
    )
    await mkdir(canonicalLogs, { recursive: true })
    await mkdir(slotLogs, { recursive: true })
    const canonicalCompact = join(canonicalLogs, 'transcript.jsonl')
    const canonicalCompactViaHome = join(
      host.homeDir,
      '.gemini',
      'antigravity-cli',
      'brain',
      convId,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    )
    const slotFull = join(slotLogs, 'transcript_full.jsonl')
    await writeFile(canonicalCompact, '{"turn":"canonical-new"}\n')
    await writeFile(slotFull, '{"turn":"slot-stale-full"}\n')

    // Step 1: default PATH points to wrapper -> returns canonical compact.
    let activeSettings = { agentDefaultEnv: { antigravity: { PATH: host.wrapperBinDir } } }
    setAntigravityHostSettingsReader(() => activeSettings)
    const first = await findAntigravityTranscriptSource(
      record,
      convId,
      new AbortController().signal
    )
    expect(first.kind).toBe('found')
    if (first.kind === 'found') {
      expect(first.source.files).toEqual([canonicalCompactViaHome])
      expect(first.source.isFullTranscript).toBe(false)
    }

    // Step 2: change global default PATH for new chats to official native binary without touching this chat ->
    // MUST still return canonical compact and MUST NOT flip to slot.full (top=true).
    activeSettings = { agentDefaultEnv: { antigravity: { PATH: host.nativeBinDir } } }
    const afterSwitch = await findAntigravityTranscriptSource(
      record,
      convId,
      new AbortController().signal
    )
    expect(afterSwitch.kind).toBe('found')
    if (afterSwitch.kind === 'found') {
      expect(afterSwitch.source.files).toEqual([canonicalCompactViaHome])
      expect(afterSwitch.source.isFullTranscript).toBe(false)
      expect(afterSwitch.source.isTopPriority).toBe(false)
    }

    // Also verify findAntigravitySessionTranscript stays canonical even with native PATH in launchEnv.
    const imported = await findAntigravitySessionTranscript({
      sessionId,
      providerSessionId: convId,
      accountHome: hostPin,
      launchEnv: { HOME: host.homeDir, PATH: host.nativeBinDir },
      dataDirectory: host.dataDir
    })
    expect(imported).toBe(canonicalCompactViaHome)

    // Control: a genuine non-Recode standard record still selects slot full (isTopPriority: true).
    const plainPin = antigravityHostAccountHome(host.plainHomeDir)
    const plainSessionId = 'chat-r3-standard'
    const plainRecord = agentSessionConversationView(
      agentSessionRecordFixture({
        sessionId: plainSessionId,
        provider: 'antigravity',
        accountHome: plainPin,
        launchedAccount: { fence: 2, accountHome: plainPin }
      })
    )
    const plainCanonicalLogs = join(
      host.plainHomeDir,
      '.gemini',
      'antigravity-cli',
      'brain',
      convId,
      '.system_generated',
      'logs'
    )
    const plainSlotLogs = join(
      antigravitySessionSlotDir(host.dataDir, plainSessionId),
      'brain',
      convId,
      '.system_generated',
      'logs'
    )
    await mkdir(plainCanonicalLogs, { recursive: true })
    await mkdir(plainSlotLogs, { recursive: true })
    await writeFile(join(plainCanonicalLogs, 'transcript.jsonl'), '{"plain":"compact"}\n')
    const plainSlotFull = join(plainSlotLogs, 'transcript_full.jsonl')
    await writeFile(plainSlotFull, '{"plain":"slot-full"}\n')

    const plainResult = await findAntigravityTranscriptSource(
      plainRecord,
      convId,
      new AbortController().signal
    )
    expect(plainResult.kind).toBe('found')
    if (plainResult.kind === 'found') {
      expect(plainResult.source.files).toEqual([plainSlotFull])
      expect(plainResult.source.isFullTranscript).toBe(true)
      expect(plainResult.source.isTopPriority).toBe(true)
    }
  })

  it('R3-#5 (P1-D): returns missing instead of slot fallback when canonical root .gemini itself is a broken symlink', async () => {
    const host = await createR3Fixture()
    vi.stubEnv('PATH', '/usr/bin:/bin:/usr/sbin:/sbin')
    vi.stubEnv('RECODE_HOME', '')
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')
    profileUserDataOverride.path = host.dataDir

    const convId = 'conv-r3-broken-gemini-root'
    const sessionId = 'chat-r3-broken-gemini'
    const slotLogs = join(
      antigravitySessionSlotDir(host.dataDir, sessionId),
      'brain',
      convId,
      '.system_generated',
      'logs'
    )
    await mkdir(slotLogs, { recursive: true })
    const slotFull = join(slotLogs, 'transcript_full.jsonl')
    await writeFile(slotFull, '{"slot":"stale-full"}\n')

    // Case A: auto mode — `.gemini` symlink points inside Recode harness whose target was removed (broken symlink).
    const brokenRecodeHome = join(host.root, 'broken-recode-home')
    await mkdir(brokenRecodeHome, { recursive: true })
    await symlink(
      join(brokenRecodeHome, '.recode', 'harnesses', 'agy', 'home', '.gemini'),
      join(brokenRecodeHome, '.gemini'),
      'dir'
    )
    const brokenRecodePin = antigravityHostAccountHome(brokenRecodeHome)
    const brokenRecodeRecord = agentSessionConversationView(
      agentSessionRecordFixture({
        sessionId,
        provider: 'antigravity',
        accountHome: brokenRecodePin
      })
    )
    expect(
      await findAntigravityTranscriptSource(
        brokenRecodeRecord,
        convId,
        new AbortController().signal
      )
    ).toEqual({ kind: 'missing' })

    // Case B: explicit ORCA_ANTIGRAVITY_STORE_OWNER=recode with `.gemini` broken symlink pointing anywhere.
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, 'recode')
    const arbitraryBrokenHome = join(host.root, 'arbitrary-broken-home')
    await mkdir(arbitraryBrokenHome, { recursive: true })
    await symlink(
      join(host.root, 'nonexistent-target'),
      join(arbitraryBrokenHome, '.gemini'),
      'dir'
    )
    const arbitraryRecord = agentSessionConversationView(
      agentSessionRecordFixture({
        sessionId,
        provider: 'antigravity',
        accountHome: antigravityHostAccountHome(arbitraryBrokenHome)
      })
    )
    expect(
      await findAntigravityTranscriptSource(arbitraryRecord, convId, new AbortController().signal)
    ).toEqual({ kind: 'missing' })

    // Case C: definitively absent `.gemini` (no symlink, directory genuinely absent) still falls back to slot.
    const absentHome = join(host.root, 'genuinely-absent-home')
    await mkdir(absentHome, { recursive: true })
    const absentRecord = agentSessionConversationView(
      agentSessionRecordFixture({
        sessionId,
        provider: 'antigravity',
        accountHome: antigravityHostAccountHome(absentHome)
      })
    )
    const fallback = await findAntigravityTranscriptSource(
      absentRecord,
      convId,
      new AbortController().signal
    )
    expect(fallback.kind).toBe('found')
    if (fallback.kind === 'found') {
      expect(fallback.source.files).toEqual([slotFull])
      expect(fallback.source.isTopPriority).toBe(false)
    }
  })
})
