import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import { resolveAcpLaunchInvocation } from '../acp/launch/acp-structured-launch-resolution'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import type * as profileStoragePaths from '../orca-profiles/profile-storage-paths'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { mergeSessionEnvironment } from '../runtime/agent-session/environment/structured-session-child-env'
import type * as launchSupport from '../runtime/agent-session/launch/structured-agent-launch-support'
import { eraseRpcMethods, type RpcContext } from '../runtime/rpc/core'
import {
  assertHostAntigravitySelectAllowed,
  assertHostAntigravitySignInAllowed,
  resolveHostAntigravityOwnership
} from '../runtime/rpc/methods/accounts/antigravity-chat-backend'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import { hostAntigravityChatCanSwitchAccount } from './antigravity-chat-can-switch-account'
import { noteAgyLoginChanged } from './antigravity-chat-route'
import { ORCA_ANTIGRAVITY_STORE_OWNER_ENV } from './antigravity-external-store'
import {
  antigravityHostAccountHome,
  checkAntigravityHostAcp,
  forgetAntigravityHostAcpChecks
} from './antigravity-host-acp'
import {
  RECODE_ACCOUNT_UNVERIFIED_MESSAGE,
  setAntigravityHostSettingsReader
} from './antigravity-host-store-owner'
import { antigravitySessionSlotDir } from './antigravity-session-store'
import {
  isRecodeAntigravityCommandLaunch,
  RECODE_ACCOUNT_MANAGED_MESSAGE
} from './antigravity-store-resolution'
import { findAntigravityTranscriptSource } from './antigravity-transcript-source-discovery'
import type * as nativeAccountHost from './native-account-host'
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

type EnvLogEntry = {
  subcommand: string
  RECODE_HOME: string | null
  ORCA_ANTIGRAVITY_STORE_OWNER: string | null
}

async function readEnvLogEntries(logFile: string): Promise<EnvLogEntry[]> {
  const raw = (await readFile(logFile, 'utf8')).trim()
  if (!raw) {
    return []
  }
  return raw.split('\n').map((line) => {
    const parsed: unknown = JSON.parse(line)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`unexpected env log entry: ${line}`)
    }
    const readNullable = (key: string): string | null => {
      const value = Reflect.get(parsed, key)
      return typeof value === 'string' ? value : null
    }
    const subcommand = Reflect.get(parsed, 'subcommand')
    return {
      subcommand: typeof subcommand === 'string' ? subcommand : '',
      RECODE_HOME: readNullable('RECODE_HOME'),
      ORCA_ANTIGRAVITY_STORE_OWNER: readNullable('ORCA_ANTIGRAVITY_STORE_OWNER')
    }
  })
}

const { ANTIGRAVITY_ACCOUNT_METHODS } =
  await import('../runtime/rpc/methods/accounts/antigravity-accounts')

function buildEnvLoggingFakeRecodeScript(logFile: string): string {
  return `#!${process.execPath}
const fs = require('node:fs')
const readline = require('node:readline')
const args = process.argv.slice(2)
if (args[0] !== 'agy') process.exit(2)
const agyArgs = args.slice(1)
const dirFlag = /^--?(?:gemini[-_]dir|app[-_]data[-_]dir)(?:=|$)/
if (agyArgs.some((arg) => dirFlag.test(arg))) {
  process.stderr.write("recode: Recode manages this application's data directory. [RC-69702-00]\\n")
  process.exit(1)
}
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({
  subcommand: agyArgs[0] ?? '',
  RECODE_HOME: process.env.RECODE_HOME ?? null,
  ORCA_ANTIGRAVITY_STORE_OWNER: process.env.ORCA_ANTIGRAVITY_STORE_OWNER ?? null
}) + '\\n')
if (agyArgs.includes('--version')) {
  process.stdout.write('1.5.17\\n')
  process.exit(0)
}
if (agyArgs[0] === 'models') {
  process.stdout.write('gemini-4-neon-high\\tGemini 4 Neon (high)\\n')
  process.exit(0)
}
if (agyArgs[0] === 'acp') {
  const rl = readline.createInterface({ input: process.stdin })
  rl.on('line', (line) => {
    if (!line.trim()) return
    const msg = JSON.parse(line)
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: '1.5.17' },
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { list: {}, resume: {}, fork: {} },
            _meta: { antigravity: { systemPrompt: { append: true } } }
          }
        }
      }) + '\\n')
    } else if (msg.method === 'session/list') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessions: [] } }) + '\\n')
    }
  })
  rl.on('close', () => process.exit(0))
  return
}
process.exit(0)
`
}

async function createMixedHostFixture(options?: { customRecodeHome?: string }) {
  const root = await mkdtemp(join(tmpdir(), 'orca-r2-mixed-'))
  tempRoots.push(root)
  const homeDir = join(root, 'home')
  const dataDir = join(root, 'orca-data')
  const recodeHome = options?.customRecodeHome ?? join(homeDir, '.recode')
  const wrapperBinDir = join(homeDir, '.local', 'bin')
  const nativeBinDir = join(root, 'native-bin')
  const envLogFile = join(root, 'env-log.jsonl')
  const harnessGeminiDir = join(recodeHome, 'harnesses', 'agy', 'home', '.gemini')
  const canonicalAppDataDir = join(harnessGeminiDir, 'antigravity-cli')
  await Promise.all([
    mkdir(join(canonicalAppDataDir, 'conversations'), { recursive: true }),
    mkdir(join(canonicalAppDataDir, 'brain'), { recursive: true }),
    mkdir(wrapperBinDir, { recursive: true }),
    mkdir(nativeBinDir, { recursive: true }),
    mkdir(dataDir, { recursive: true })
  ])
  await symlink(harnessGeminiDir, join(homeDir, '.gemini'), 'dir')

  const recodePath = join(wrapperBinDir, 'recode')
  await writeFile(recodePath, buildEnvLoggingFakeRecodeScript(envLogFile), { mode: 0o755 })
  await chmod(recodePath, 0o755)

  const wrapperAgyPath = join(wrapperBinDir, 'agy')
  await writeFile(wrapperAgyPath, `#!/bin/sh\nexec "${recodePath}" agy "$@"\n`, { mode: 0o755 })
  await chmod(wrapperAgyPath, 0o755)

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
    dataDir,
    recodeHome,
    wrapperBinDir,
    nativeBinDir,
    wrapperAgyPath,
    nativeAgyPath,
    canonicalAppDataDir,
    envLogFile
  }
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

describe.skipIf(process.platform === 'win32')('Antigravity Recode R2 review fixes', () => {
  it('P1-A: pins RECODE_HOME to host process value and strips OWNER across chat, session merge, models probe, and runtime probe', async () => {
    // Scenario 1: Host has RECODE_HOME unset; launch + session/project env try to redirect RECODE_HOME and spoof OWNER.
    const hostUnset = await createMixedHostFixture()
    vi.stubEnv('PATH', '/usr/bin:/bin:/usr/sbin:/sbin')
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')
    vi.stubEnv('RECODE_HOME', '')
    const hostPin = antigravityHostAccountHome(hostUnset.homeDir)

    const invUnset = await resolveAcpLaunchInvocation(ANTIGRAVITY_LAUNCH_SPEC, hostPin, {
      chat: 'r2-p1a-unset',
      resolveEnvironment: async () => ({
        HOME: hostUnset.homeDir,
        PATH: hostUnset.wrapperBinDir
      }),
      resolveLaunchEnv: () => ({
        RECODE_HOME: '/var/empty',
        [ORCA_ANTIGRAVITY_STORE_OWNER_ENV]: 'standard'
      }),
      dataDirectory: hostUnset.dataDir
    })
    const mergedUnset = mergeSessionEnvironment(
      {
        RECODE_HOME: '/tmp/project-evil-recode',
        [ORCA_ANTIGRAVITY_STORE_OWNER_ENV]: 'standard',
        PROJECT_KEEP: 'ok'
      },
      invUnset.env,
      invUnset.envToDelete
    )
    const finalChildUnset = resolveProviderChildEnv(
      { env: mergedUnset.env, envToDelete: mergedUnset.inheritedEnvToDelete },
      { ...process.env, RECODE_HOME: '/inherited/should-be-removed' }
    )
    expect(finalChildUnset.RECODE_HOME).toBeUndefined()
    expect(finalChildUnset[ORCA_ANTIGRAVITY_STORE_OWNER_ENV]).toBeUndefined()
    expect(finalChildUnset.PROJECT_KEEP).toBe('ok')

    // Model discovery probe (`agy models`) and runtime probe (`initialize` + `session/list`) also pin/strip child env.
    const probe = createAcpModelCatalogProbe(ANTIGRAVITY_LAUNCH_SPEC, {
      resolveEnvironment: async () => ({
        HOME: hostUnset.homeDir,
        PATH: hostUnset.wrapperBinDir,
        RECODE_HOME: '/var/empty',
        [ORCA_ANTIGRAVITY_STORE_OWNER_ENV]: 'standard'
      }),
      dataDirectory: hostUnset.dataDir
    })
    await probe(hostPin)
    expect(
      await checkAntigravityHostAcp(
        {
          command: hostUnset.wrapperAgyPath,
          env: {
            HOME: hostUnset.homeDir,
            PATH: hostUnset.wrapperBinDir,
            RECODE_HOME: '/var/empty',
            [ORCA_ANTIGRAVITY_STORE_OWNER_ENV]: 'standard'
          },
          envToDelete: [],
          homePath: hostUnset.homeDir,
          stateDirectory: hostUnset.dataDir
        },
        { sessions: true, start: true }
      )
    ).toBe('ready')
    const loggedUnset = await readEnvLogEntries(hostUnset.envLogFile)
    expect(loggedUnset.some((entry) => entry.subcommand === 'models')).toBe(true)
    expect(loggedUnset.some((entry) => entry.subcommand === 'acp')).toBe(true)
    for (const entry of loggedUnset) {
      expect(entry.RECODE_HOME).toBeNull()
      expect(entry.ORCA_ANTIGRAVITY_STORE_OWNER).toBeNull()
    }

    // Scenario 2: Host explicitly sets RECODE_HOME; launch + session overrides must be pinned back to host RECODE_HOME.
    const customRecodeRoot = await mkdtemp(join(tmpdir(), 'orca-r2-custom-recode-'))
    tempRoots.push(customRecodeRoot)
    const hostPinned = await createMixedHostFixture({ customRecodeHome: customRecodeRoot })
    vi.stubEnv('RECODE_HOME', customRecodeRoot)
    const pinnedPin = antigravityHostAccountHome(hostPinned.homeDir)

    const invPinned = await resolveAcpLaunchInvocation(ANTIGRAVITY_LAUNCH_SPEC, pinnedPin, {
      chat: 'r2-p1a-pinned',
      resolveEnvironment: async () => ({
        HOME: hostPinned.homeDir,
        PATH: hostPinned.wrapperBinDir
      }),
      resolveLaunchEnv: () => ({
        RECODE_HOME: '/var/empty',
        [ORCA_ANTIGRAVITY_STORE_OWNER_ENV]: 'standard'
      }),
      dataDirectory: hostPinned.dataDir
    })
    const mergedPinned = mergeSessionEnvironment(
      {
        RECODE_HOME: '/tmp/session-override',
        [ORCA_ANTIGRAVITY_STORE_OWNER_ENV]: 'standard'
      },
      invPinned.env,
      invPinned.envToDelete
    )
    const finalChildPinned = resolveProviderChildEnv(
      { env: mergedPinned.env, envToDelete: mergedPinned.inheritedEnvToDelete },
      process.env
    )
    expect(finalChildPinned.RECODE_HOME).toBe(customRecodeRoot)
    expect(finalChildPinned[ORCA_ANTIGRAVITY_STORE_OWNER_ENV]).toBeUndefined()

    expect(
      await checkAntigravityHostAcp(
        {
          command: hostPinned.wrapperAgyPath,
          env: {
            HOME: hostPinned.homeDir,
            PATH: hostPinned.wrapperBinDir,
            RECODE_HOME: '/var/empty',
            [ORCA_ANTIGRAVITY_STORE_OWNER_ENV]: 'standard'
          },
          envToDelete: [],
          homePath: hostPinned.homeDir,
          stateDirectory: hostPinned.dataDir
        },
        { sessions: true, start: true }
      )
    ).toBe('ready')
    const loggedPinned = await readEnvLogEntries(hostPinned.envLogFile)
    expect(loggedPinned.length).toBeGreaterThan(0)
    for (const entry of loggedPinned) {
      expect(entry.RECODE_HOME).toBe(customRecodeRoot)
      expect(entry.ORCA_ANTIGRAVITY_STORE_OWNER).toBeNull()
    }
  })

  it('P1-B: preserves runtime this-binding, fails closed on unverified store, unifies production service/Settings/SignIn/transcripts, and parses terminal env PATH', async () => {
    const host = await createMixedHostFixture()
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')
    vi.stubEnv('RECODE_HOME', '')
    profileUserDataOverride.path = host.dataDir

    // 1. Real class instance whose requireStore() depends on `this.store` (previously lost `this` and coerced to false).
    class BoundStoreRuntime {
      private readonly store: { getSettings: () => Record<string, unknown> }
      constructor(settings: Record<string, unknown>) {
        this.store = { getSettings: () => settings }
      }
      requireStore() {
        return this.store
      }
    }
    class BrokenStoreRuntime {
      requireStore(): never {
        throw new Error('store unavailable')
      }
    }

    hostLaunchEnvOverride.env = { HOME: host.homeDir, PATH: host.wrapperBinDir }
    const boundRuntime = new BoundStoreRuntime({
      agentDefaultEnv: { antigravity: { PATH: host.wrapperBinDir } }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests requireStore this-binding on a real class instance.
    const boundRuntimeArg = boundRuntime as never
    expect(await resolveHostAntigravityOwnership(boundRuntimeArg)).toBe('recode')

    const brokenRuntime = new BrokenStoreRuntime()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests fail-closed handling when requireStore throws.
    const brokenRuntimeArg = brokenRuntime as never
    expect(await resolveHostAntigravityOwnership(brokenRuntimeArg)).toBe('unknown')
    await expect(
      assertHostAntigravitySelectAllowed(brokenRuntimeArg, {
        isManagedExternally: async () => false
      })
    ).rejects.toThrow(RECODE_ACCOUNT_UNVERIFIED_MESSAGE)
    await expect(
      assertHostAntigravitySignInAllowed(brokenRuntimeArg, undefined, {
        isManagedExternally: async () => false
      })
    ).rejects.toThrow(RECODE_ACCOUNT_UNVERIFIED_MESSAGE)

    // 2. Real production service factory (`native-account-host.ts`) bidirectional mixed-install parity.
    vi.resetModules()
    const [
      { setAppEnvironment },
      { setSecretStore },
      { setAntigravityHostSettingsReader: setFreshSettingsReader },
      { getAntigravityAccountService: getFreshHostService }
    ] = await Promise.all([
      import('../../shared/app-lifecycle/app-environment'),
      import('../../shared/secure-storage/secret-store'),
      import('./antigravity-host-store-owner'),
      import('./native-account-host')
    ])
    const envStub: AppEnvironment = {
      getPath: (name) => (name === 'home' ? host.homeDir : host.dataDir),
      getAppPath: () => host.root,
      getVersion: () => '0.0.0',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    }
    setAppEnvironment(envStub)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' }),
      encryptString: (v) => Buffer.from(v, 'utf8'),
      decryptString: (b) => b.toString('utf8')
    })

    let activeSettings: { agentDefaultEnv?: { antigravity?: Record<string, string> } } = {}
    setFreshSettingsReader(() => activeSettings)
    setAntigravityHostSettingsReader(() => activeSettings)
    const prodHostService = await getFreshHostService({ runtime: 'host' })

    const hostPin = antigravityHostAccountHome(host.homeDir)
    const sessionId = 'r2-mixed-transcript'
    const record = agentSessionConversationView(
      agentSessionRecordFixture({ sessionId, provider: 'antigravity', accountHome: hostPin })
    )
    const convId = 'conv-mixed-parity'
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
    const slotFull = join(slotLogs, 'transcript_full.jsonl')
    await writeFile(canonicalCompact, '{"canonical":"compact"}\n')
    await writeFile(slotFull, '{"slot":"full"}\n')

    // Direction A: process PATH prefers official native agy, agent PATH prefers Recode wrapper -> ALL report Recode.
    vi.stubEnv('PATH', host.nativeBinDir)
    activeSettings = { agentDefaultEnv: { antigravity: { PATH: host.wrapperBinDir } } }
    hostLaunchEnvOverride.env = { HOME: host.homeDir, PATH: host.wrapperBinDir }
    expect(await prodHostService.isManagedExternally()).toBe(true)
    expect(await resolveHostAntigravityOwnership(boundRuntimeArg)).toBe('recode')
    expect(await hostAntigravityChatCanSwitchAccount(record, undefined)).toBe(false)
    const recodeTranscript = await findAntigravityTranscriptSource(
      record,
      convId,
      new AbortController().signal
    )
    expect(recodeTranscript.kind).toBe('found')
    if (recodeTranscript.kind === 'found') {
      expect(recodeTranscript.source.isFullTranscript).toBe(false)
    }

    // Direction B: process PATH is minimal Dock PATH, agent PATH prefers official native agy ->
    // new-launch account/Settings ownership reports Standard, while an existing Recode-harness
    // transcript record preserves its canonical priority without flipping to stale slot full.
    vi.stubEnv('PATH', '/usr/bin:/bin:/usr/sbin:/sbin')
    activeSettings = { agentDefaultEnv: { antigravity: { PATH: host.nativeBinDir } } }
    hostLaunchEnvOverride.env = { HOME: host.homeDir, PATH: host.nativeBinDir }
    const nativeBoundRuntime = new BoundStoreRuntime(activeSettings)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests standard parity on a class runtime instance.
    const nativeBoundRuntimeArg = nativeBoundRuntime as never
    expect(await prodHostService.isManagedExternally()).toBe(false)
    expect(await resolveHostAntigravityOwnership(nativeBoundRuntimeArg)).toBe('standard')
    const preservedTranscript = await findAntigravityTranscriptSource(
      record,
      convId,
      new AbortController().signal
    )
    expect(preservedTranscript.kind).toBe('found')
    if (preservedTranscript.kind === 'found') {
      expect(preservedTranscript.source.isFullTranscript).toBe(false)
    }
    setFreshSettingsReader(null)

    // 3. SignInStart (changeAccount) rejects BEFORE any reconcile/addCurrentAccount when bound runtime resolves to Recode.
    vi.stubEnv('PATH', host.nativeBinDir)
    activeSettings = { agentDefaultEnv: { antigravity: { PATH: host.wrapperBinDir } } }
    hostLaunchEnvOverride.env = { HOME: host.homeDir, PATH: host.wrapperBinDir }
    const signInNative = harness(credential('a'))
    const storeWriteSpy = vi.spyOn(signInNative.store, 'write')
    const standardService = new AntigravityAccountService(
      signInNative.store,
      signInNative.backend,
      undefined,
      async (token) => ({
        email: `${token}@example.invalid`,
        subject: token,
        issuer: 'https://accounts.google.com'
      })
    )
    mockedHostAccountService.service = standardService
    vi.mocked(signInNative.backend.read).mockClear()
    vi.mocked(signInNative.backend.write).mockClear()
    storeWriteSpy.mockClear()
    const signInStart = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
      (method) => method.name === 'accounts.antigravityChatSignInStart'
    )!
    if ('stream' in signInStart) {
      throw new Error('expected request/response signInStart')
    }
    const signInCtx: RpcContext = { runtime: boundRuntimeArg, caller: { kind: 'local-cli' } }
    await expect(signInStart.handler({ intent: 'changeAccount' }, signInCtx)).rejects.toThrow(
      RECODE_ACCOUNT_MANAGED_MESSAGE
    )
    expect(vi.mocked(signInNative.backend.read)).not.toHaveBeenCalled()
    expect(vi.mocked(signInNative.backend.write)).not.toHaveBeenCalled()
    expect(storeWriteSpy).not.toHaveBeenCalled()

    // 4. Terminal command line parsing: applies leading PATH= / env PATH= assignments and fails closed on unparseable commands.
    const emptyBinDir = join(host.root, 'empty-bin')
    await mkdir(emptyBinDir, { recursive: true })
    const dockEnv = { HOME: host.homeDir, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }

    expect(
      await isRecodeAntigravityCommandLaunch({
        env: dockEnv,
        command: `env PATH=${host.nativeBinDir} agy --model gemini-4-neon`
      })
    ).toBe(false)
    expect(
      await isRecodeAntigravityCommandLaunch({
        env: dockEnv,
        command: `PATH=${host.nativeBinDir} agy`
      })
    ).toBe(false)
    expect(
      await isRecodeAntigravityCommandLaunch({
        env: dockEnv,
        command: `env -i PATH=${host.nativeBinDir} agy`
      })
    ).toBe(false)
    expect(
      await isRecodeAntigravityCommandLaunch({
        env: { HOME: host.homeDir, PATH: host.nativeBinDir },
        command: `env PATH=${host.wrapperBinDir} agy`
      })
    ).toBe(true)
    expect(
      await isRecodeAntigravityCommandLaunch({
        env: dockEnv,
        command: `env PATH=${host.nativeBinDir} ${host.wrapperAgyPath}`
      })
    ).toBe(true)
    // Unparseable shell invocations fail closed on a Recode host (never permit native writes).
    for (const ambiguous of [
      `env -S "PATH=${host.nativeBinDir} agy"`,
      'sh -c "agy"',
      'env PATH=$CUSTOM_BIN agy',
      'env -u PATH agy',
      `env PATH=${emptyBinDir} agy`
    ]) {
      expect(
        await isRecodeAntigravityCommandLaunch({ env: dockEnv, command: ambiguous }),
        `expected fail-closed for: ${ambiguous}`
      ).toBe(true)
    }
    // Same ambiguous command on a non-Recode standard home does not falsely classify as Recode.
    const plainHome = join(host.root, 'plain-home')
    await mkdir(join(plainHome, '.gemini'), { recursive: true })
    expect(
      await isRecodeAntigravityCommandLaunch({
        env: { HOME: plainHome, PATH: '/usr/bin:/bin' },
        command: 'sh -c "agy"'
      })
    ).toBe(false)
  })

  it('P1-C: blocks external addCurrentAccount and keeps list/readCurrent/usage/remove strictly isolated from native reads and vault refreshes', async () => {
    let externallyManaged = false
    const native = harness(credential('a'))
    const storeWriteSpy = vi.spyOn(native.store, 'write')
    const service = new AntigravityAccountService(
      native.store,
      native.backend,
      undefined,
      async (token) => ({
        email: `${token}@example.invalid`,
        subject: token,
        issuer: 'https://accounts.google.com'
      }),
      { signInHoldsLogin: () => false },
      () => true,
      async () => externallyManaged
    )

    // Standard mode seeds 2 accounts normally.
    await service.addCurrentAccount()
    native.setNative(credential('b'))
    const seeded = await service.addCurrentAccount()
    const accountA = seeded.accounts.find((row) => row.subject === 'a')!.id
    expect(storeWriteSpy).toHaveBeenCalled()

    // Flip to external Recode mode and reset every native + vault spy (including quiet readWithoutPrompt).
    externallyManaged = true
    const readWithoutPromptSpy = vi.fn(async () => ({
      credential: null
    }))
    native.backend.readWithoutPrompt = readWithoutPromptSpy
    vi.mocked(native.backend.read).mockClear()
    vi.mocked(native.backend.write).mockClear()
    readWithoutPromptSpy.mockClear()
    storeWriteSpy.mockClear()

    // 1. Direct service addCurrentAccount rejects with 0 native reads, 0 native writes, 0 vault writes.
    await expect(service.addCurrentAccount()).rejects.toThrow(RECODE_ACCOUNT_MANAGED_MESSAGE)
    expect(vi.mocked(native.backend.read)).not.toHaveBeenCalled()
    expect(readWithoutPromptSpy).not.toHaveBeenCalled()
    expect(vi.mocked(native.backend.write)).not.toHaveBeenCalled()
    expect(storeWriteSpy).not.toHaveBeenCalled()

    // 2. Direct RPC accounts.antigravityAddCurrent rejects with 0 native reads/writes and 0 vault writes.
    mockedHostAccountService.service = service
    const addCurrentMethod = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
      (method) => method.name === 'accounts.antigravityAddCurrent'
    )!
    if ('stream' in addCurrentMethod) {
      throw new Error('expected request/response addCurrentMethod')
    }
    const minimalRuntime = { onAntigravityAccountSwitched: async () => ({}) }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies only minimal runtime hook for addCurrent rejection test.
    const rpcCtx: RpcContext = { runtime: minimalRuntime as never, caller: { kind: 'local-cli' } }
    await expect(addCurrentMethod.handler({ runtime: 'host' }, rpcCtx)).rejects.toThrow(
      RECODE_ACCOUNT_MANAGED_MESSAGE
    )
    expect(vi.mocked(native.backend.read)).not.toHaveBeenCalled()
    expect(vi.mocked(native.backend.write)).not.toHaveBeenCalled()
    expect(storeWriteSpy).not.toHaveBeenCalled()

    // 3. listAccounts, readCurrentAccount, and runPromptFreeUsageOp perform 0 native reads, 0 native writes, 0 vault writes.
    const listed = await service.listAccounts()
    expect(listed.externallyManagedBy).toBe('recode')
    expect(listed.currentAccount).toBeNull()
    expect(listed.activeAccountId).toBeNull()
    expect(listed.restoresSelectionAtLaunch).toBeUndefined()

    const current = await service.readCurrentAccount()
    expect(current.externallyManagedBy).toBe('recode')
    expect(current.currentAccount).toBeNull()

    const usageOp = vi.fn(async () => 'ran')
    expect(await service.runPromptFreeUsageOp(usageOp)).toBeUndefined()
    expect(usageOp).not.toHaveBeenCalled()

    expect(vi.mocked(native.backend.read)).not.toHaveBeenCalled()
    expect(readWithoutPromptSpy).not.toHaveBeenCalled()
    expect(vi.mocked(native.backend.write)).not.toHaveBeenCalled()
    expect(storeWriteSpy).not.toHaveBeenCalled()

    // 4. removeAccount in external mode removes archived Orca vault entry without reading/writing Recode native credentials.
    const afterRemove = await service.removeAccount(accountA)
    expect(afterRemove.externallyManagedBy).toBe('recode')
    expect(afterRemove.accounts.some((row) => row.id === accountA)).toBe(false)
    expect(vi.mocked(native.backend.read)).not.toHaveBeenCalled()
    expect(readWithoutPromptSpy).not.toHaveBeenCalled()
    expect(vi.mocked(native.backend.write)).not.toHaveBeenCalled()
    expect(storeWriteSpy).toHaveBeenCalledTimes(1)
  })

  it('P1-D: refuses slot fallback when canonical logs or chunk directories are broken symlinks or non-directory files', async () => {
    const host = await createMixedHostFixture()
    vi.stubEnv('PATH', '/usr/bin:/bin:/usr/sbin:/sbin')
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')
    vi.stubEnv('RECODE_HOME', '')
    profileUserDataOverride.path = host.dataDir

    const hostPin = antigravityHostAccountHome(host.homeDir)
    const sessionId = 'chat-r2-p1d'
    const record = agentSessionConversationView(
      agentSessionRecordFixture({ sessionId, provider: 'antigravity', accountHome: hostPin })
    )
    const slotBase = antigravitySessionSlotDir(host.dataDir, sessionId)

    const seedSlotFull = async (convId: string): Promise<string> => {
      const slotLogs = join(slotBase, 'brain', convId, '.system_generated', 'logs')
      await mkdir(slotLogs, { recursive: true })
      const file = join(slotLogs, 'transcript_full.jsonl')
      await writeFile(file, '{"slot":"stale-full"}\n')
      return file
    }

    // 1. Canonical `logs` itself is a broken directory symlink -> MUST return missing, NEVER slot.
    const brokenLogsConv = 'conv-broken-logs-symlink'
    await seedSlotFull(brokenLogsConv)
    const brokenLogsParent = join(
      host.canonicalAppDataDir,
      'brain',
      brokenLogsConv,
      '.system_generated'
    )
    await mkdir(brokenLogsParent, { recursive: true })
    await symlink(join(host.root, 'missing-logs-target'), join(brokenLogsParent, 'logs'))
    expect(
      await findAntigravityTranscriptSource(record, brokenLogsConv, new AbortController().signal)
    ).toEqual({ kind: 'missing' })

    // 2. Canonical `.system_generated` ancestor is a broken directory symlink -> MUST return missing.
    const brokenAncestorConv = 'conv-broken-ancestor-symlink'
    await seedSlotFull(brokenAncestorConv)
    const brokenAncestorParent = join(host.canonicalAppDataDir, 'brain', brokenAncestorConv)
    await mkdir(brokenAncestorParent, { recursive: true })
    await symlink(
      join(host.root, 'missing-sysgen-target'),
      join(brokenAncestorParent, '.system_generated')
    )
    expect(
      await findAntigravityTranscriptSource(
        record,
        brokenAncestorConv,
        new AbortController().signal
      )
    ).toEqual({ kind: 'missing' })

    // 3. Canonical `chunks/transcript` is a broken directory symlink -> MUST return missing.
    const brokenChunkLinkConv = 'conv-broken-chunk-symlink'
    await seedSlotFull(brokenChunkLinkConv)
    const brokenChunkParent = join(
      host.canonicalAppDataDir,
      'brain',
      brokenChunkLinkConv,
      '.system_generated',
      'logs',
      'chunks'
    )
    await mkdir(brokenChunkParent, { recursive: true })
    await symlink(join(host.root, 'missing-chunk-dir'), join(brokenChunkParent, 'transcript'))
    expect(
      await findAntigravityTranscriptSource(
        record,
        brokenChunkLinkConv,
        new AbortController().signal
      )
    ).toEqual({ kind: 'missing' })

    // 4. Canonical `chunks/transcript` is a regular file (ENOTDIR on readdir) -> MUST return missing.
    const fileChunkConv = 'conv-chunk-path-is-file'
    await seedSlotFull(fileChunkConv)
    const fileChunkParent = join(
      host.canonicalAppDataDir,
      'brain',
      fileChunkConv,
      '.system_generated',
      'logs',
      'chunks'
    )
    await mkdir(fileChunkParent, { recursive: true })
    await writeFile(join(fileChunkParent, 'transcript'), 'not-a-directory\n')
    expect(
      await findAntigravityTranscriptSource(record, fileChunkConv, new AbortController().signal)
    ).toEqual({ kind: 'missing' })

    // 5. Canonical `chunks` root itself is a regular file -> MUST return missing.
    const fileChunksRootConv = 'conv-chunks-root-is-file'
    await seedSlotFull(fileChunksRootConv)
    const fileChunksRootLogs = join(
      host.canonicalAppDataDir,
      'brain',
      fileChunksRootConv,
      '.system_generated',
      'logs'
    )
    await mkdir(fileChunksRootLogs, { recursive: true })
    await writeFile(join(fileChunksRootLogs, 'chunks'), 'not-a-directory\n')
    expect(
      await findAntigravityTranscriptSource(
        record,
        fileChunksRootConv,
        new AbortController().signal
      )
    ).toEqual({ kind: 'missing' })

    // 6. Standard mode still prefers slot full even when canonical chunks path is broken.
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, 'standard')
    const stdResult = await findAntigravityTranscriptSource(
      record,
      fileChunkConv,
      new AbortController().signal
    )
    expect(stdResult.kind).toBe('found')
    if (stdResult.kind === 'found') {
      expect(stdResult.source.isFullTranscript).toBe(true)
    }
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')

    // 7. Definitively absent canonical (ENOENT under valid brain dir) still falls back to slot.
    const absentCanonicalConv = 'conv-definitively-absent'
    const fallbackSlotFile = await seedSlotFull(absentCanonicalConv)
    const fallback = await findAntigravityTranscriptSource(
      record,
      absentCanonicalConv,
      new AbortController().signal
    )
    expect(fallback.kind).toBe('found')
    if (fallback.kind === 'found') {
      expect(fallback.source.files).toEqual([fallbackSlotFile])
      expect(fallback.source.isTopPriority).toBe(false)
    }
  })
})
