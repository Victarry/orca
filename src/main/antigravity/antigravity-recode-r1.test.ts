import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentPickerModelMenu,
  agentPickerModels
} from '../../shared/agent-launch/picker/agent-launch-picker-catalog'
import { composeAntigravityLaunchModel } from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import { resolveAcpLaunchInvocation } from '../acp/launch/acp-structured-launch-resolution'
import { acpConcreteModelId } from '../acp/options/acp-option-write-resolution'
import { agentModelCatalogResultFromEntry } from '../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { agentModelCatalogFingerprint } from '../native-chat/agent-model-catalog/agent-model-catalog-fingerprint'
import { createAgentModelCatalogFilePersistence } from '../native-chat/agent-model-catalog/agent-model-catalog-persistence'
import { AgentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import type * as profileStoragePaths from '../orca-profiles/profile-storage-paths'
import type * as launchSupport from '../runtime/agent-session/launch/structured-agent-launch-support'
import { eraseRpcMethods, type RpcContext } from '../runtime/rpc/core'
import { withAntigravityChatBackend } from '../runtime/rpc/methods/accounts/antigravity-chat-backend'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import { antigravityAgyOrcaAccountHome } from './antigravity-agy-orca-home'
import { antigravityChatAuthEnvironment } from './antigravity-chat-auth-environment'
import { noteAgyLoginChanged } from './antigravity-chat-route'
import {
  ORCA_ANTIGRAVITY_STORE_OWNER_ENV,
  RECODE_ORCA_HOME_UNSUPPORTED_MESSAGE
} from './antigravity-external-store'
import {
  antigravityHostAccountHome,
  checkAntigravityHostAcp,
  forgetAntigravityHostAcpChecks
} from './antigravity-host-acp'
import { parseAgyModelListing } from './antigravity-model-listing'
import { antigravitySessionSlotDir } from './antigravity-session-store'
import {
  RECODE_ACCOUNT_MANAGED_LABEL,
  RECODE_ACCOUNT_MANAGED_MESSAGE,
  resolveAntigravityCommandExecutable
} from './antigravity-store-resolution'
import { findAntigravityTranscriptSource } from './antigravity-transcript-source-discovery'
import {
  prepareAntigravityAccountForLaunch,
  prepareAntigravityAccountForTerminalLaunch
} from './native-account-launch'
import { AntigravitySelectionSuperseded } from './native-account-selection-commit'
import type * as nativeAccountHost from './native-account-host'
import { AntigravityAccountService } from './native-account-service'
import { credential, harness } from './native-account-test-fixtures'

vi.mock('./antigravity-chat-api-key-store', () => ({
  readAntigravityChatApiKey: async () => 'orca-saved-api-key',
  hasAntigravityChatApiKey: async () => true
}))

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

const FAKE_RECODE_SCRIPT = `#!${process.execPath}
const readline = require('node:readline')
const args = process.argv.slice(2)
if (args[0] !== 'agy') process.exit(2)
const agyArgs = args.slice(1)
const dirFlag = /^--?(?:gemini[-_]dir|app[-_]data[-_]dir)(?:=|$)/
if (agyArgs.some((arg) => dirFlag.test(arg))) {
  process.stderr.write("recode: Recode manages this application's data directory. [RC-69702-00]\\n")
  process.exit(1)
}
if (agyArgs.includes('--version')) {
  process.stdout.write('1.5.17\\n')
  process.exit(0)
}
if (agyArgs[0] === 'models') {
  process.stderr.write('Fetching available models...\\n')
  process.stdout.write([
    'gemini-4-neon-low\\tGemini 4 Neon (low)',
    'gemini-4-neon-medium\\tGemini 4 Neon (medium)',
    'gemini-4-neon-high\\tGemini 4 Neon (high)',
    'gemini-4-neon-xhigh\\tGemini 4 Neon (xhigh)',
    'gemini-4-carbon-high\\tGemini 4 Carbon (high)',
    'claude-opus-5-5-medium\\tClaude Opus 5.5 (medium)',
    'claude-opus-5-5-high\\tClaude Opus 5.5 (high)'
  ].join('\\n') + '\\n')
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

async function createMixedRecodeAndNativeHost() {
  const root = await mkdtemp(join(tmpdir(), 'orca-mixed-agy-'))
  tempRoots.push(root)
  const homeDir = join(root, 'home')
  const dataDir = join(root, 'orca-data')
  const wrapperBinDir = join(homeDir, '.local', 'bin')
  const nativeBinDir = join(root, 'native-bin')
  const harnessGeminiDir = join(homeDir, '.recode', 'harnesses', 'agy', 'home', '.gemini')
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
  await writeFile(recodePath, FAKE_RECODE_SCRIPT, { mode: 0o755 })
  await chmod(recodePath, 0o755)

  const wrapperAgyPath = join(wrapperBinDir, 'agy')
  await writeFile(wrapperAgyPath, `#!/bin/sh\nexec "${recodePath}" agy "$@"\n`, { mode: 0o755 })
  await chmod(wrapperAgyPath, 0o755)

  // Real binary-like native agy (NUL byte makes it non-script, matching native ELF/Mach-O).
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
    wrapperBinDir,
    nativeBinDir,
    wrapperAgyPath,
    nativeAgyPath,
    recodePath,
    canonicalAppDataDir
  }
}

function hasAnyDirFlag(args: readonly string[]): boolean {
  return args.some((arg) => /^--?(?:gemini[-_]dir|app[-_]data[-_]dir)(?:=|$)/.test(arg))
}

afterEach(async () => {
  vi.unstubAllEnvs()
  profileUserDataOverride.path = null
  hostLaunchEnvOverride.env = null
  mockedHostAccountService.service = null
  forgetAntigravityHostAcpChecks()
  noteAgyLoginChanged()
  await Promise.all(
    tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {}))
  )
})

describe.skipIf(process.platform === 'win32')('Antigravity Recode R1 review fixes', () => {
  it('P1-1: resolves executable and store owner once across mixed native + wrapper PATH overlays', async () => {
    const host = await createMixedRecodeAndNativeHost()
    vi.stubEnv('PATH', '/usr/bin:/bin:/usr/sbin:/sbin')
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')
    vi.stubEnv('RECODE_HOME', '')
    const hostPin = antigravityHostAccountHome(host.homeDir)
    const orcaPin = antigravityAgyOrcaAccountHome(host.dataDir)

    // 1. Minimal Dock base PATH + no launch overlay -> wrapper -> Recode spec.
    const dockDefault = await resolveAcpLaunchInvocation(ANTIGRAVITY_LAUNCH_SPEC, hostPin, {
      chat: 'mixed-dock-default',
      resolveEnvironment: async () => ({
        HOME: host.homeDir,
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin'
      }),
      dataDirectory: host.dataDir
    })
    expect(dockDefault.command).toBe(host.wrapperAgyPath)
    expect(dockDefault.spec.prepareSessionStore).toBeUndefined()
    expect(dockDefault.spec.modelDiscovery.kind).toBe('command')
    expect(hasAnyDirFlag(dockDefault.spec.args({ fullAccess: true, pluginDirs: [] }))).toBe(false)

    // 2. Minimal Dock base PATH + launch PATH pointing to native agy -> standard spec with bound hooks.
    const dockNativeOverlay = await resolveAcpLaunchInvocation(ANTIGRAVITY_LAUNCH_SPEC, hostPin, {
      chat: 'mixed-dock-native',
      resolveEnvironment: async () => ({
        HOME: host.homeDir,
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin'
      }),
      resolveLaunchEnv: () => ({ PATH: host.nativeBinDir }),
      dataDirectory: host.dataDir
    })
    expect(dockNativeOverlay.command).toBe(host.nativeAgyPath)
    expect(dockNativeOverlay.spec.prepareSessionStore).toBeTypeOf('function')
    expect(dockNativeOverlay.spec.modelDiscovery.kind).toBe('session')
    const nativeSlotFromOverlay = await dockNativeOverlay.spec.prepareSessionStore!({
      sessionId: 'mixed-dock-native',
      dataDirectory: host.dataDir,
      accountHome: hostPin,
      env: dockNativeOverlay.env,
      assertCurrent: () => {}
    })
    expect(nativeSlotFromOverlay?.args).toContain('--gemini-dir')
    expect(nativeSlotFromOverlay?.args).toContain('--app-data-dir')
    const discoveryArgs =
      dockNativeOverlay.spec.modelDiscovery.kind === 'session'
        ? await dockNativeOverlay.spec.modelDiscovery.argsInSessionFolder!(
            host.dataDir,
            ['acp'],
            dockNativeOverlay.env
          )
        : []
    expect(discoveryArgs).toContain('--gemini-dir')

    // 3. Base PATH pointing to native agy + no launch overlay -> standard spec AND prepareSessionStore still creates slot.
    const baseNative = await resolveAcpLaunchInvocation(ANTIGRAVITY_LAUNCH_SPEC, hostPin, {
      chat: 'mixed-base-native',
      resolveEnvironment: async () => ({ HOME: host.homeDir, PATH: host.nativeBinDir }),
      dataDirectory: host.dataDir
    })
    expect(baseNative.command).toBe(host.nativeAgyPath)
    const baseNativeSlot = await baseNative.spec.prepareSessionStore!({
      sessionId: 'mixed-base-native',
      dataDirectory: host.dataDir,
      accountHome: hostPin,
      env: baseNative.env,
      assertCurrent: () => {}
    })
    expect(baseNativeSlot?.args).toContain('--gemini-dir')
    expect(baseNativeSlot?.args).toContain('--app-data-dir')

    // 4. Base PATH pointing to native agy + launch PATH pointing to Recode wrapper + existing Orca pin ->
    //    MUST enter Recode old-pin rejection branch with ZERO --gemini-dir / --app-data-dir leakage.
    const wrapperOverlayOnOldPin = await resolveAcpLaunchInvocation(
      ANTIGRAVITY_LAUNCH_SPEC,
      orcaPin,
      {
        chat: 'mixed-wrapper-old-pin',
        resolveEnvironment: async () => ({ HOME: host.homeDir, PATH: host.nativeBinDir }),
        resolveLaunchEnv: () => ({ PATH: host.wrapperBinDir }),
        dataDirectory: host.dataDir
      }
    )
    expect(wrapperOverlayOnOldPin.command).toBe(host.wrapperAgyPath)
    expect(wrapperOverlayOnOldPin.spec.prepareSessionStore).toBeUndefined()
    expect(wrapperOverlayOnOldPin.spec.modelDiscovery).toEqual({
      kind: 'unavailable',
      reason: RECODE_ORCA_HOME_UNSUPPORTED_MESSAGE
    })
    expect(
      hasAnyDirFlag(wrapperOverlayOnOldPin.spec.args({ fullAccess: true, pluginDirs: [] }))
    ).toBe(false)
    await expect(
      wrapperOverlayOnOldPin.spec.account.prepare!(
        wrapperOverlayOnOldPin.env,
        undefined,
        () => {},
        'chat'
      )
    ).rejects.toThrow(RECODE_ORCA_HOME_UNSUPPORTED_MESSAGE)

    // 5. antigravityChatAuthEnvironment respects the resolved executable path without re-probing.
    expect(
      await antigravityChatAuthEnvironment(
        { method: 'gemini-api-key' },
        { HOME: host.homeDir, PATH: '/usr/bin:/bin' },
        { executablePath: host.nativeAgyPath }
      )
    ).toEqual({ GEMINI_API_KEY: 'orca-saved-api-key' })
    expect(
      await antigravityChatAuthEnvironment(
        { method: 'gemini-api-key' },
        { HOME: host.homeDir, PATH: host.nativeBinDir },
        { executablePath: host.wrapperAgyPath }
      )
    ).toEqual({})
  })

  it('P1-1: extracts terminal executable paths from command lines with flags, quotes, and recode agy', async () => {
    const host = await createMixedRecodeAndNativeHost()
    vi.stubEnv('PATH', '/usr/bin:/bin:/usr/sbin:/sbin')
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')
    vi.stubEnv('RECODE_HOME', '')

    const spacedDir = join(host.root, 'dir with spaces')
    await mkdir(spacedDir, { recursive: true })
    const spacedWrapper = join(spacedDir, 'agy')
    await writeFile(spacedWrapper, `#!/bin/sh\nexec "${host.recodePath}" agy "$@"\n`, {
      mode: 0o755
    })
    await chmod(spacedWrapper, 0o755)

    expect(
      await resolveAntigravityCommandExecutable(`${host.wrapperAgyPath} --model gemini-4-neon`)
    ).toBe(host.wrapperAgyPath)
    expect(await resolveAntigravityCommandExecutable(`"${spacedWrapper}" --conversation abc`)).toBe(
      spacedWrapper
    )
    expect(await resolveAntigravityCommandExecutable(spacedWrapper)).toBe(spacedWrapper)
    expect(
      await resolveAntigravityCommandExecutable(`FOO=1 env BAR=2 ${host.nativeAgyPath} --help`)
    ).toBe(host.nativeAgyPath)
    expect(
      await resolveAntigravityCommandExecutable('recode agy --model gemini-4-neon', {
        searchPath: host.wrapperBinDir,
        homeDir: host.homeDir
      })
    ).toBe(host.recodePath)

    // Terminal launch with full command line pointing to Recode wrapper returns { foreign: true }.
    expect(
      await prepareAntigravityAccountForTerminalLaunch({
        launchAgent: 'antigravity',
        command: `"${spacedWrapper}" --model gemini-4-neon`,
        env: { HOME: host.homeDir, PATH: host.nativeBinDir },
        envIsComplete: true
      })
    ).toEqual({ foreign: true })
    expect(
      await prepareAntigravityAccountForLaunch({
        launchAgent: 'antigravity',
        command: `${host.wrapperAgyPath} --model gemini-4-neon`,
        env: { HOME: host.homeDir, PATH: host.nativeBinDir },
        envIsComplete: true
      })
    ).toBeUndefined()
  })

  it('P1-2: cold-start Recode picker populates models via `agy models` and live listings survive restart hydration', async () => {
    const host = await createMixedRecodeAndNativeHost()
    vi.stubEnv('PATH', '/usr/bin:/bin:/usr/sbin:/sbin')
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')
    vi.stubEnv('RECODE_HOME', '')
    const hostPin = antigravityHostAccountHome(host.homeDir)
    const fingerprint = agentModelCatalogFingerprint({
      agent: 'antigravity',
      accountHome: hostPin,
      wslDistro: null
    })

    // Cold start: empty store has 0 selectable picker rows until probe runs.
    const coldStore = new AgentModelCatalogStore()
    expect(
      agentPickerModels({ agent: 'antigravity', catalog: { origin: 'unknown' } }, 'chat')
    ).toEqual([])

    // Probe runs `agy models` directly with ZERO dir flags and ZERO ACP sessions.
    const connectSession = vi.fn()
    const probe = createAcpModelCatalogProbe(ANTIGRAVITY_LAUNCH_SPEC, {
      resolveEnvironment: async () => ({
        HOME: host.homeDir,
        PATH: `${host.wrapperBinDir}:${process.env.PATH ?? '/usr/bin:/bin'}`
      }),
      dataDirectory: host.dataDir,
      connectSession
    })
    const probeResult = await probe(hostPin)
    expect(connectSession).not.toHaveBeenCalled()

    coldStore.recordSuccess(
      fingerprint,
      'antigravity',
      {
        models: probeResult.models,
        origin: 'probe'
      },
      'discovery'
    )
    const coldCatalog = agentModelCatalogResultFromEntry(coldStore.get(fingerprint)!, true, false)
    const coldRows = agentPickerModels({ agent: 'antigravity', catalog: coldCatalog }, 'chat')
    const neonRow = coldRows.find((row) => row.id === 'gemini-4-neon')
    expect(neonRow).toBeDefined()
    expect(neonRow?.efforts.map((choice) => choice.value)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh'
    ])
    expect(coldRows.some((row) => row.id === 'claude-opus-5-5')).toBe(true)

    const menu = agentPickerModelMenu({ agent: 'antigravity', catalog: coldCatalog }, 'chat', {
      model: 'gemini-4-neon',
      effort: 'xhigh'
    })
    expect(menu.rows.some((row) => row.id === 'gemini-4-neon')).toBe(true)
    const sessionModelState = {
      currentModelId: '',
      availableModels: [
        { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (low)' },
        { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (medium)' },
        { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (high)' },
        { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (xhigh)' },
        { modelId: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (medium)' },
        { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (high)' }
      ]
    }
    expect(
      acpConcreteModelId('gemini-4-neon', 'xhigh', sessionModelState, ANTIGRAVITY_ACP_DIALECT)
    ).toBe('gemini-4-neon-xhigh')
    expect(
      acpConcreteModelId('claude-opus-5-5', 'medium', sessionModelState, ANTIGRAVITY_ACP_DIALECT)
    ).toBe('claude-opus-5-5-medium')
    expect(composeAntigravityLaunchModel('gemini-4-neon-high', 'xhigh')).toBe('gemini-4-neon')

    // Incompatible Orca-owned pin still refuses model discovery cleanly.
    await expect(probe(antigravityAgyOrcaAccountHome(host.dataDir))).rejects.toThrow(
      RECODE_ORCA_HOME_UNSUPPORTED_MESSAGE
    )

    // Live-session listing persists to disk and hydrates immediately into a fresh store after restart.
    const persistenceDir = join(host.root, 'catalog-db')
    await mkdir(persistenceDir, { recursive: true })
    const liveModels = parseAgyModelListing(
      [
        'gemini-4-neon-low\tGemini 4 Neon (low)',
        'gemini-4-neon-xhigh\tGemini 4 Neon (xhigh)',
        'gemini-4-argon-high\tGemini 4 Argon (high)'
      ].join('\n')
    )
    const liveStore = new AgentModelCatalogStore()
    const persistence1 = createAgentModelCatalogFilePersistence(persistenceDir)
    await liveStore.attachPersistence(persistence1)
    liveStore.recordSuccess(
      fingerprint,
      'antigravity',
      {
        models: liveModels,
        origin: 'live-session'
      },
      'live'
    )
    await persistence1.flush()
    await persistence1.close()

    const restartedStore = new AgentModelCatalogStore()
    const persistence2 = createAgentModelCatalogFilePersistence(persistenceDir)
    await restartedStore.attachPersistence(persistence2)
    try {
      const hydratedCatalog = agentModelCatalogResultFromEntry(
        restartedStore.get(fingerprint)!,
        true,
        false
      )
      expect(hydratedCatalog.origin).toBe('live-session')
      const hydratedRows = agentPickerModels(
        { agent: 'antigravity', catalog: hydratedCatalog },
        'chat'
      )
      expect(
        hydratedRows.find((row) => row.id === 'gemini-4-neon')?.efforts.map((c) => c.value)
      ).toEqual(['low', 'xhigh'])
      expect(hydratedRows.some((row) => row.id === 'gemini-4-argon-high')).toBe(true)
    } finally {
      await persistence2.close()
    }
  })

  it('P1-3: blocks host credential writes, RPC select/sign-in, and reflects Recode ownership in Settings', async () => {
    const host = await createMixedRecodeAndNativeHost()
    vi.stubEnv('PATH', '/usr/bin:/bin:/usr/sbin:/sbin')
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')
    vi.stubEnv('RECODE_HOME', '')
    profileUserDataOverride.path = host.dataDir

    // Seed two saved accounts on a mock credential backend and flip external management on.
    let externallyManaged = false
    const native = harness(credential('a'))
    const guardedService = new AntigravityAccountService(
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
    await guardedService.addCurrentAccount()
    native.setNative(credential('b'))
    const seeded = await guardedService.addCurrentAccount()
    native.setNative(credential('a'))
    const accountA = seeded.accounts.find((row) => row.subject === 'a')!.id
    const accountB = seeded.accounts.find((row) => row.subject === 'b')!.id

    // Standard mode: selectAccount succeeds and calls backend.write.
    vi.mocked(native.backend.write).mockClear()
    const selectedStandard = await guardedService.selectAccount(accountB)
    expect(selectedStandard.activeAccountId).toBe(accountB)
    expect(vi.mocked(native.backend.write)).toHaveBeenCalledTimes(1)

    // Recode mode: service, automatic selection, launch restore, direct RPC select, and sign-in start NEVER call write.
    externallyManaged = true
    vi.mocked(native.backend.write).mockClear()
    expect(await guardedService.automaticSelectionReady()).toBe(false)
    expect(await guardedService.prepareForLaunch()).toBeNull()
    await expect(guardedService.selectAccount(accountA)).rejects.toThrow(
      RECODE_ACCOUNT_MANAGED_MESSAGE
    )
    await expect(
      guardedService.selectAccount(accountA, undefined, {
        source: accountB,
        prepare: async () => () => {}
      })
    ).rejects.toBeInstanceOf(AntigravitySelectionSuperseded)
    expect(vi.mocked(native.backend.write)).not.toHaveBeenCalled()

    // Direct RPCs: accounts.antigravitySelect & accounts.antigravityChatSignInStart both reject cleanly.
    mockedHostAccountService.service = guardedService
    hostLaunchEnvOverride.env = {
      HOME: host.homeDir,
      PATH: `${host.wrapperBinDir}:${process.env.PATH ?? '/usr/bin:/bin'}`
    }
    const runtimeStub = {
      requireStore: () => ({
        getSettings: () => ({ antigravityChatAuth: { method: 'gemini-api-key' } })
      }),
      onAntigravityAccountSwitched: vi.fn(async () => ({})),
      answerAntigravityAsk: vi.fn(async () => ({}))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies only requireStore/onAntigravityAccountSwitched/answerAntigravityAsk read by these RPC handlers.
    const runtime: RpcContext['runtime'] = runtimeStub as never
    const rpcContext: RpcContext = { runtime, caller: { kind: 'local-cli' } }
    const selectMethod = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
      (method) => method.name === 'accounts.antigravitySelect'
    )!
    const signInStartMethod = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
      (method) => method.name === 'accounts.antigravityChatSignInStart'
    )!
    if ('stream' in selectMethod || 'stream' in signInStartMethod) {
      throw new Error('expected request/response RPC methods')
    }

    await expect(
      selectMethod.handler({ target: { runtime: 'host' }, accountId: accountA }, rpcContext)
    ).rejects.toThrow(RECODE_ACCOUNT_MANAGED_MESSAGE)
    await expect(
      selectMethod.handler(
        { target: { runtime: 'host' }, accountId: accountA, answersAsk: true },
        rpcContext
      )
    ).rejects.toThrow(RECODE_ACCOUNT_MANAGED_MESSAGE)
    await expect(signInStartMethod.handler({ intent: 'signIn' }, rpcContext)).rejects.toThrow(
      RECODE_ACCOUNT_MANAGED_MESSAGE
    )
    await expect(
      signInStartMethod.handler({ intent: 'changeAccount' }, rpcContext)
    ).rejects.toThrow(RECODE_ACCOUNT_MANAGED_MESSAGE)
    expect(vi.mocked(native.backend.write)).not.toHaveBeenCalled()

    // Settings backend state reflects Recode management, strips restoresSelectionAtLaunch & chatKeyOnAgy.
    expect(
      await checkAntigravityHostAcp(
        {
          command: host.wrapperAgyPath,
          env: { HOME: host.homeDir, PATH: host.wrapperBinDir },
          envToDelete: [],
          homePath: host.homeDir,
          stateDirectory: host.dataDir
        },
        { sessions: true, start: true }
      )
    ).toBe('ready')
    const hostState = await withAntigravityChatBackend(
      runtime,
      { runtime: 'host' },
      { ...(await guardedService.listAccounts()), restoresSelectionAtLaunch: true }
    )
    expect(hostState.externallyManagedBy).toBe('recode')
    expect(hostState.externallyManagedLabel).toBe(RECODE_ACCOUNT_MANAGED_LABEL)
    expect(hostState.externallyManagedNote).toBe(RECODE_ACCOUNT_MANAGED_MESSAGE)
    expect(hostState.restoresSelectionAtLaunch).toBeUndefined()
    expect(hostState.chatKeyOnAgy).toBeUndefined()
    expect(hostState.agyInstalled).toBe(true)
    expect(hostState.chatUsesAgy).toBe(true)
    expect(hostState.chatAgyVersion).toBe('1.5.17')

    // WSL target uses its own non-Recode service and stays untouched even when the host runtime is Recode-managed.
    const wslService = new AntigravityAccountService(
      native.store,
      native.backend,
      undefined,
      async (token) => ({
        email: `${token}@example.invalid`,
        subject: token,
        issuer: 'https://accounts.google.com'
      })
    )
    const wslState = await withAntigravityChatBackend(
      runtime,
      { runtime: 'wsl', wslDistro: 'Ubuntu' },
      await wslService.listAccounts()
    )
    expect(wslState.externallyManagedBy).toBeUndefined()
    expect(wslState.resolvedWslDistro).toBe('Ubuntu')
  })

  it('P1-4: prefers canonical compact/chunks over stale slot full and never masks unreadable canonical sources', async () => {
    const host = await createMixedRecodeAndNativeHost()
    vi.stubEnv('PATH', '/usr/bin:/bin:/usr/sbin:/sbin')
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')
    vi.stubEnv('RECODE_HOME', '')
    profileUserDataOverride.path = host.dataDir

    const hostPin = antigravityHostAccountHome(host.homeDir)
    const sessionId = 'chat-p1-4'
    const record = agentSessionConversationView(
      agentSessionRecordFixture({
        sessionId,
        provider: 'antigravity',
        accountHome: hostPin
      })
    )
    const slotBase = antigravitySessionSlotDir(host.dataDir, sessionId)

    // Case 1: Canonical newer compact transcript.jsonl vs stale slot transcript_full.jsonl.
    const compactConvId = 'conv-compact-vs-slot-full'
    const canonicalCompactLogs = join(
      host.canonicalAppDataDir,
      'brain',
      compactConvId,
      '.system_generated',
      'logs'
    )
    const slotCompactLogs = join(slotBase, 'brain', compactConvId, '.system_generated', 'logs')
    await mkdir(canonicalCompactLogs, { recursive: true })
    await mkdir(slotCompactLogs, { recursive: true })
    const canonicalCompactFile = join(canonicalCompactLogs, 'transcript.jsonl')
    const slotFullFile = join(slotCompactLogs, 'transcript_full.jsonl')
    await writeFile(canonicalCompactFile, '{"canonical":"compact"}\n')
    await writeFile(slotFullFile, '{"slot":"stale-full"}\n')

    const recodeCompact = await findAntigravityTranscriptSource(
      record,
      compactConvId,
      new AbortController().signal
    )
    expect(recodeCompact.kind).toBe('found')
    if (recodeCompact.kind === 'found') {
      expect(recodeCompact.source.files).toEqual([
        join(
          host.homeDir,
          '.gemini',
          'antigravity-cli',
          'brain',
          compactConvId,
          '.system_generated',
          'logs',
          'transcript.jsonl'
        )
      ])
      expect(recodeCompact.source.isFullTranscript).toBe(false)
    }

    // Standard mode preserves global full-first (slot full beats canonical compact).
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, 'standard')
    const standardCompact = await findAntigravityTranscriptSource(
      record,
      compactConvId,
      new AbortController().signal
    )
    expect(standardCompact.kind).toBe('found')
    if (standardCompact.kind === 'found') {
      expect(standardCompact.source.files).toEqual([slotFullFile])
      expect(standardCompact.source.isFullTranscript).toBe(true)
    }
    vi.stubEnv(ORCA_ANTIGRAVITY_STORE_OWNER_ENV, '')

    // Case 2: Canonical compact chunks vs stale slot transcript_full.jsonl.
    const chunkConvId = 'conv-chunks-vs-slot-full'
    const canonicalChunkDir = join(
      host.canonicalAppDataDir,
      'brain',
      chunkConvId,
      '.system_generated',
      'logs',
      'chunks',
      'transcript'
    )
    const slotChunkLogs = join(slotBase, 'brain', chunkConvId, '.system_generated', 'logs')
    await mkdir(canonicalChunkDir, { recursive: true })
    await mkdir(slotChunkLogs, { recursive: true })
    await writeFile(join(canonicalChunkDir, '000001.jsonl'), '{"canonical":"chunk"}\n')
    await writeFile(join(slotChunkLogs, 'transcript_full.jsonl'), '{"slot":"stale-full"}\n')

    const recodeChunks = await findAntigravityTranscriptSource(
      record,
      chunkConvId,
      new AbortController().signal
    )
    expect(recodeChunks.kind).toBe('found')
    if (recodeChunks.kind === 'found') {
      expect(recodeChunks.source.files).toEqual([
        join(
          host.homeDir,
          '.gemini',
          'antigravity-cli',
          'brain',
          chunkConvId,
          '.system_generated',
          'logs',
          'chunks',
          'transcript',
          '000001.jsonl'
        )
      ])
      expect(recodeChunks.source.isFullTranscript).toBe(false)
    }

    // Case 3: Unreadable/unsafe canonical entry (broken symlink) MUST NOT fall back to stale slot.
    const brokenConvId = 'conv-unreadable-canonical'
    const canonicalBrokenLogs = join(
      host.canonicalAppDataDir,
      'brain',
      brokenConvId,
      '.system_generated',
      'logs'
    )
    const slotBrokenLogs = join(slotBase, 'brain', brokenConvId, '.system_generated', 'logs')
    await mkdir(canonicalBrokenLogs, { recursive: true })
    await mkdir(slotBrokenLogs, { recursive: true })
    await symlink(
      join(host.root, 'missing-target.jsonl'),
      join(canonicalBrokenLogs, 'transcript_full.jsonl')
    )
    await writeFile(join(slotBrokenLogs, 'transcript_full.jsonl'), '{"slot":"stale-full"}\n')

    const recodeBroken = await findAntigravityTranscriptSource(
      record,
      brokenConvId,
      new AbortController().signal
    )
    expect(recodeBroken).toEqual({ kind: 'missing' })

    // Case 4: Unsearchable canonical logs dir (EACCES) MUST NOT fall back to stale slot.
    const deniedConvId = 'conv-denied-canonical'
    const canonicalDeniedLogs = join(
      host.canonicalAppDataDir,
      'brain',
      deniedConvId,
      '.system_generated',
      'logs'
    )
    const slotDeniedLogs = join(slotBase, 'brain', deniedConvId, '.system_generated', 'logs')
    await mkdir(canonicalDeniedLogs, { recursive: true })
    await mkdir(slotDeniedLogs, { recursive: true })
    await writeFile(join(canonicalDeniedLogs, 'transcript.jsonl'), '{"canonical":"hidden"}\n')
    await writeFile(join(slotDeniedLogs, 'transcript_full.jsonl'), '{"slot":"stale-full"}\n')
    await chmod(dirname(canonicalDeniedLogs), 0o000)
    try {
      const recodeDenied = await findAntigravityTranscriptSource(
        record,
        deniedConvId,
        new AbortController().signal
      )
      expect(recodeDenied).toEqual({ kind: 'missing' })
    } finally {
      await chmod(dirname(canonicalDeniedLogs), 0o755)
    }

    // Case 5: Definitively absent canonical (ENOENT) safely falls back to slot with isTopPriority: false.
    const slotOnlyConvId = 'conv-slot-fallback'
    const slotOnlyLogs = join(slotBase, 'brain', slotOnlyConvId, '.system_generated', 'logs')
    await mkdir(slotOnlyLogs, { recursive: true })
    const slotOnlyFile = join(slotOnlyLogs, 'transcript_full.jsonl')
    await writeFile(slotOnlyFile, '{"slot":"only"}\n')

    const recodeFallback = await findAntigravityTranscriptSource(
      record,
      slotOnlyConvId,
      new AbortController().signal
    )
    expect(recodeFallback.kind).toBe('found')
    if (recodeFallback.kind === 'found') {
      expect(recodeFallback.source.files).toEqual([slotOnlyFile])
      expect(recodeFallback.source.isTopPriority).toBe(false)
    }
  })
})
