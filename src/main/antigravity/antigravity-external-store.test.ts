import { execFile } from 'node:child_process'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { copyAcpConversation } from '../acp/conversation-copy/acp-conversation-copy'
import { AcpAtRestCommandCatalog } from '../acp/discovery/acp-at-rest-commands'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import type {
  AcpPreparedAccount,
  AcpSessionStoreLaunchFields
} from '../acp/launch/acp-launch-contract'
import {
  currentAcpLaunchAccount,
  prepareAcpLaunch
} from '../acp/launch/acp-structured-launch-preparation'
import { resolveAcpLaunchInvocation } from '../acp/launch/acp-structured-launch-resolution'
import { AcpTextTasks } from '../acp/text-task/acp-text-task'
import { AgentConversationCopyError } from '../native-chat/conversation-adoption/agent-conversation-copy-error'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import type * as profileStoragePaths from '../orca-profiles/profile-storage-paths'
import { fetchInactiveAntigravityAccountUsage } from '../rate-limits/providers/antigravity/antigravity-inactive-account-usage'
import type { HostAntigravityRunner } from '../rate-limits/providers/antigravity/antigravity-usage-host-program'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import { antigravityAgyOrcaAccountHome } from './antigravity-agy-orca-home'
import { resolveAntigravityBrainDir } from './antigravity-brain-paths'
import { antigravityChatAuthEnvironment } from './antigravity-chat-auth-environment'
import { hostAntigravityChatCanSwitchAccount } from './antigravity-chat-can-switch-account'
import { antigravityAgySignIn, noteAgyLoginChanged } from './antigravity-chat-route'
import {
  antigravityStorePolicy,
  isPathWithinDirectory,
  isRecodeAgyWrapperScript,
  ORCA_ANTIGRAVITY_STORE_OWNER_ENV,
  RECODE_COPY_UNSUPPORTED_MESSAGE,
  RECODE_MODEL_DISCOVERY_UNSUPPORTED_MESSAGE,
  RECODE_ORCA_HOME_UNSUPPORTED_MESSAGE,
  RECODE_SLOT_ONLY_CONVERSATION_MESSAGE,
  resolveAntigravityStoreOwner
} from './antigravity-external-store'
import {
  antigravityHostAccountHome,
  checkAntigravityHostAcp,
  forgetAntigravityHostAcpChecks
} from './antigravity-host-acp'
import { ANTIGRAVITY_SESSION_STORE_HOOKS } from './antigravity-session-store-hooks'
import { antigravitySessionSlotDir } from './antigravity-session-store'
import { findAntigravitySessionTranscript } from './antigravity-transcript-import'
import { findAntigravityTranscriptSource } from './antigravity-transcript-source-discovery'
import { agySessionModelDiscovery } from './agy-session-model-discovery'
import {
  prepareAntigravityAccountForLaunch,
  restoreSelectedAntigravityAccount
} from './native-account-launch'

const execFileAsync = promisify(execFile)

vi.mock('./antigravity-chat-api-key-store', () => ({
  readAntigravityChatApiKey: async () => 'orca-saved-secret-key',
  hasAntigravityChatApiKey: async () => true
}))

const tempRoots: string[] = []
const profileUserDataOverride = vi.hoisted((): { path: string | null } => ({ path: null }))
vi.mock('../orca-profiles/profile-storage-paths', async (importOriginal) => {
  const original = await importOriginal<typeof profileStoragePaths>()
  return {
    ...original,
    getProfileUserDataPath: () => profileUserDataOverride.path ?? original.getProfileUserDataPath()
  }
})

afterEach(async () => {
  vi.unstubAllEnvs()
  profileUserDataOverride.path = null
  forgetAntigravityHostAcpChecks()
  noteAgyLoginChanged()
  await Promise.all(
    tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {}))
  )
})

const FAKE_RECODE_NODE_SCRIPT = `#!/usr/bin/env node
const readline = require('node:readline')
const args = process.argv.slice(2)
if (args[0] !== 'agy') {
  process.stderr.write('unexpected subcommand\\n')
  process.exit(2)
}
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

type FakeRecodeHost = {
  root: string
  homeDir: string
  dataDir: string
  recodeHome: string
  harnessGeminiDir: string
  canonicalGeminiDir: string
  canonicalAppDataDir: string
  agyPath: string
  recodePath: string
  shellEnv: Record<string, string>
}

async function createFakeRecodeHost(options?: {
  customRecodeHome?: string
  symlinkAgyToRecode?: boolean
}): Promise<FakeRecodeHost> {
  const root = await mkdtemp(join(tmpdir(), 'orca-recode-host-'))
  tempRoots.push(root)
  const homeDir = join(root, 'home')
  const dataDir = join(root, 'orca-data')
  const recodeHome = options?.customRecodeHome ?? join(homeDir, '.recode')
  const harnessGeminiDir = join(recodeHome, 'harnesses', 'agy', 'home', '.gemini')
  const canonicalAppDataDir = join(harnessGeminiDir, 'antigravity-cli')
  const binDir = join(homeDir, '.local', 'bin')
  await mkdir(join(canonicalAppDataDir, 'conversations'), { recursive: true })
  await mkdir(join(canonicalAppDataDir, 'brain'), { recursive: true })
  await mkdir(binDir, { recursive: true })
  await mkdir(dataDir, { recursive: true })

  const canonicalGeminiDir = join(homeDir, '.gemini')
  await symlink(harnessGeminiDir, canonicalGeminiDir, 'dir')

  const recodePath = join(binDir, 'recode')
  await writeFile(recodePath, FAKE_RECODE_NODE_SCRIPT, { mode: 0o755 })
  await chmod(recodePath, 0o755)

  const agyPath = join(binDir, 'agy')
  if (options?.symlinkAgyToRecode) {
    await symlink(recodePath, agyPath)
  } else {
    const wrapper = [
      '#!/bin/sh',
      'unset GEMINI_HOME',
      'recode_home="${RECODE_HOME:-$HOME/.recode}"',
      `recode_bin="${recodePath}"`,
      'exec "$recode_bin" agy "$@"'
    ].join('\n')
    await writeFile(agyPath, `${wrapper}\n`, { mode: 0o755 })
    await chmod(agyPath, 0o755)
  }

  return {
    root,
    homeDir,
    dataDir,
    recodeHome,
    harnessGeminiDir,
    canonicalGeminiDir,
    canonicalAppDataDir,
    agyPath,
    recodePath,
    shellEnv: {
      HOME: homeDir,
      USERPROFILE: homeDir,
      PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`
    }
  }
}

async function createStandardHost() {
  const root = await mkdtemp(join(tmpdir(), 'orca-standard-agy-'))
  tempRoots.push(root)
  const homeDir = join(root, 'home')
  const dataDir = join(root, 'orca-data')
  const binDir = join(homeDir, '.local', 'bin')
  const canonicalAppDataDir = join(homeDir, '.gemini', 'antigravity-cli')
  await mkdir(join(canonicalAppDataDir, 'conversations'), { recursive: true })
  await mkdir(join(canonicalAppDataDir, 'brain'), { recursive: true })
  await mkdir(binDir, { recursive: true })
  await mkdir(dataDir, { recursive: true })
  const agyPath = join(binDir, 'agy')
  await writeFile(agyPath, '#!/bin/sh\nexec /opt/google/agy/bin/agy "$@"\n', { mode: 0o755 })
  await chmod(agyPath, 0o755)
  return {
    root,
    homeDir,
    dataDir,
    canonicalAppDataDir,
    agyPath,
    shellEnv: { HOME: homeDir, USERPROFILE: homeDir, PATH: binDir }
  }
}

function hasAnyDirFlag(args: readonly string[]): boolean {
  return args.some((arg) => /^--?(?:gemini[-_]dir|app[-_]data[-_]dir)(?:=|$)/.test(arg))
}

describe.skipIf(process.platform === 'win32')('Antigravity Recode external store', () => {
  it('auto-detects Recode wrapper + harness symlink and rejects negative / prefix-bypass cases', async () => {
    const recode = await createFakeRecodeHost()
    expect(
      await resolveAntigravityStoreOwner({
        env: { PATH: '/usr/bin:/bin' },
        homeDir: recode.homeDir
      })
    ).toBe('recode')

    const policy = antigravityStorePolicy('recode', recode.homeDir)
    expect(policy).toMatchObject({
      owner: 'recode',
      allowsDirFlags: false,
      allowsSessionSlots: false,
      allowsIsolatedProbes: false,
      allowsForkCopy: false,
      allowsChatNaming: false,
      allowsInactiveAccountUsage: false,
      managesHostAccount: false,
      paths: {
        canonicalGeminiDir: join(recode.homeDir, '.gemini'),
        canonicalAppDataDir: join(recode.homeDir, '.gemini', 'antigravity-cli'),
        canonicalBrainDir: join(recode.homeDir, '.gemini', 'antigravity-cli', 'brain')
      }
    })

    // Symlink directly to recode binary + custom RECODE_HOME also auto-detects as recode.
    const customRecodeRoot = await mkdtemp(join(tmpdir(), 'orca-custom-recode-'))
    tempRoots.push(customRecodeRoot)
    const symlinkHost = await createFakeRecodeHost({
      customRecodeHome: customRecodeRoot,
      symlinkAgyToRecode: true
    })
    expect(
      await resolveAntigravityStoreOwner({
        env: { PATH: '/usr/bin:/bin', RECODE_HOME: customRecodeRoot },
        homeDir: symlinkHost.homeDir
      })
    ).toBe('recode')

    // Standard native/non-Recode agy on a Recode-linked ~/.gemini stays standard.
    const nativeBinary = join(recode.root, 'native-agy')
    await writeFile(nativeBinary, Buffer.concat([Buffer.from('#!/bin/sh\n'), Buffer.from([0, 1])]))
    expect(
      await resolveAntigravityStoreOwner({
        env: {},
        homeDir: recode.homeDir,
        executablePath: nativeBinary
      })
    ).toBe('standard')
    expect(isRecodeAgyWrapperScript('#!/bin/sh\n# recode agy\nexec /opt/agy/bin/agy "$@"\n')).toBe(
      false
    )
    expect(isRecodeAgyWrapperScript('#!/bin/sh\nexec myrecode agy "$@"\n')).toBe(false)

    // Standard host with non-Recode agy stays standard.
    const std = await createStandardHost()
    expect(await resolveAntigravityStoreOwner({ env: std.shellEnv, homeDir: std.homeDir })).toBe(
      'standard'
    )

    // Recode wrapper present, but ~/.gemini is NOT linked into Recode harness -> standard.
    const unlinkedHome = join(recode.root, 'unlinked-home')
    await mkdir(join(unlinkedHome, '.gemini'), { recursive: true })
    expect(
      await resolveAntigravityStoreOwner({
        env: {},
        homeDir: unlinkedHome,
        executablePath: recode.agyPath
      })
    ).toBe('standard')

    // Sibling prefix bypass (~/.recode/harnesses/agy-evil) is rejected.
    expect(
      isPathWithinDirectory(
        join(recode.recodeHome, 'harnesses', 'agy-evil', 'home', '.gemini'),
        join(recode.recodeHome, 'harnesses', 'agy')
      )
    ).toBe(false)
    const evilHome = join(recode.root, 'evil-home')
    const evilTarget = join(evilHome, '.recode', 'harnesses', 'agy-evil', 'home', '.gemini')
    await mkdir(evilTarget, { recursive: true })
    await mkdir(join(evilHome, '.recode', 'harnesses', 'agy'), { recursive: true })
    await symlink(evilTarget, join(evilHome, '.gemini'), 'dir')
    expect(
      await resolveAntigravityStoreOwner({
        env: {},
        homeDir: evilHome,
        executablePath: recode.agyPath
      })
    ).toBe('standard')
  })

  it('honors host ORCA_ANTIGRAVITY_STORE_OWNER override and ignores project/session env spoofing', async () => {
    const recode = await createFakeRecodeHost()
    const std = await createStandardHost()

    expect(
      await resolveAntigravityStoreOwner({
        env: { [ORCA_ANTIGRAVITY_STORE_OWNER_ENV]: 'standard' },
        homeDir: recode.homeDir,
        executablePath: recode.agyPath
      })
    ).toBe('standard')
    expect(
      await resolveAntigravityStoreOwner({
        env: { [ORCA_ANTIGRAVITY_STORE_OWNER_ENV]: 'recode' },
        homeDir: std.homeDir,
        executablePath: std.agyPath
      })
    ).toBe('recode')

    // A chat/project launch env trying to spoof ORCA_ANTIGRAVITY_STORE_OWNER=recode on a standard host is ignored.
    const invocation = await resolveAcpLaunchInvocation(
      ANTIGRAVITY_LAUNCH_SPEC,
      antigravityHostAccountHome(std.homeDir),
      {
        chat: 'chat-spoof',
        resolveEnvironment: async () => std.shellEnv,
        resolveLaunchEnv: () => ({
          [ORCA_ANTIGRAVITY_STORE_OWNER_ENV]: 'recode',
          RECODE_HOME: recode.recodeHome
        }),
        resolveCommand: () => std.agyPath,
        dataDirectory: std.dataDir
      }
    )
    expect(invocation.spec.prepareSessionStore).toBeTypeOf('function')
    const prepared = await prepareAcpLaunch(
      async () => ({
        ...invocation,
        sessionId: 'chat-spoof',
        dataDirectory: std.dataDir,
        accountHome: antigravityHostAccountHome(std.homeDir),
        args: invocation.spec.args({ fullAccess: true, pluginDirs: [] })
      }),
      () => {}
    )
    expect(prepared.args).toContain('--gemini-dir')
    expect(prepared.args).toContain('--app-data-dir')
  })

  it('launches, resumes, retries, and runs workers in Recode mode with zero dir flags, zero slots, and account/fork protection', async () => {
    const recode = await createFakeRecodeHost()
    const convId = '11111111-2222-4333-8444-555555555555'
    const canonicalDb = join(recode.canonicalAppDataDir, 'conversations', `${convId}.db`)
    await writeFile(canonicalDb, 'canonical-db-bytes')

    // Seed an empty leftover agy-sessions/<hash> slot from a previous failed 308 run.
    const leftoverSlot = antigravitySessionSlotDir(recode.dataDir, 'chat-leftover')
    await mkdir(join(leftoverSlot, 'conversations'), { recursive: true })
    await writeFile(join(leftoverSlot, 'settings.json'), '{"legacy":"keep"}')

    // hostBackend.select always pins host ~/.gemini in Recode mode, even if Orca saved API-key auth.
    const selectedHome = await ANTIGRAVITY_LAUNCH_SPEC.hostBackend.select({
      command: recode.agyPath,
      env: recode.shellEnv,
      envToDelete: [],
      homePath: recode.homeDir,
      stateDirectory: recode.dataDir,
      settings: { antigravityChatAuth: { method: 'gemini-api-key' } },
      startsProgram: false
    })
    expect(selectedHome).toEqual(antigravityHostAccountHome(recode.homeDir))

    // Saved Orca API key is not propagated into Recode child env.
    expect(
      await antigravityChatAuthEnvironment({ method: 'gemini-api-key' }, recode.shellEnv)
    ).toEqual({})

    // New/resumed/worker launch with fullAccess + additionalDirs produces zero dir flags and zero slots.
    const invocation = await resolveAcpLaunchInvocation(
      ANTIGRAVITY_LAUNCH_SPEC,
      antigravityHostAccountHome(recode.homeDir),
      {
        chat: 'chat-leftover',
        resumeNativeId: convId,
        resolveEnvironment: async () => recode.shellEnv,
        resolveCommandSettings: () => ({ antigravityChatAuth: { method: 'gemini-api-key' } }),
        resolveCommand: () => recode.agyPath,
        dataDirectory: recode.dataDir
      }
    )
    expect(invocation.antigravityChatAuth).toBeUndefined()
    expect(invocation.env.GEMINI_API_KEY).toBeUndefined()
    expect(invocation.spec.prepareSessionStore).toBeUndefined()
    expect(invocation.spec.prepareCopyStore).toBeUndefined()
    expect(invocation.spec.copyUnsupportedReason).toBe(RECODE_COPY_UNSUPPORTED_MESSAGE)

    type PreparedLaunchInput = typeof invocation &
      AcpSessionStoreLaunchFields & {
        accountHome: ReturnType<typeof antigravityHostAccountHome>
        args: string[]
        preparedAccount?: AcpPreparedAccount
      }
    const prepared = await prepareAcpLaunch<PreparedLaunchInput>(
      async () => ({
        ...invocation,
        sessionId: 'chat-new-recode',
        dataDirectory: recode.dataDir,
        accountHome: antigravityHostAccountHome(recode.homeDir),
        args: invocation.spec.args({
          fullAccess: true,
          pluginDirs: [],
          additionalDirs: ['/tmp/scratch-dir']
        })
      }),
      () => {}
    )
    expect(prepared.args).toEqual([
      'acp',
      '--dangerously-skip-permissions',
      '--add-dir',
      '/tmp/scratch-dir'
    ])
    expect(hasAnyDirFlag(prepared.args)).toBe(false)
    expect(prepared.preparedAccount).toEqual({ foreign: true })
    expect(prepared.commitSessionMigration).toBeUndefined()
    expect(prepared.discardSessionMigration).toBeUndefined()

    // Retry / refresh before spawn stays flag-free and keeps foreign account untouched.
    const refreshed = await currentAcpLaunchAccount(prepared, () => {}, { force: true })
    expect(hasAnyDirFlag(refreshed.args)).toBe(false)

    // No new slot created; leftover empty slot & canonical DB remain untouched.
    await expect(
      lstat(antigravitySessionSlotDir(recode.dataDir, 'chat-new-recode'))
    ).rejects.toThrow()
    expect(await readFile(join(leftoverSlot, 'settings.json'), 'utf8')).toBe('{"legacy":"keep"}')
    expect(await readFile(canonicalDb, 'utf8')).toBe('canonical-db-bytes')

    // Native Google account hooks treat Recode as foreign / externally managed.
    expect(await restoreSelectedAntigravityAccount(recode.shellEnv)).toEqual({ foreign: true })
    expect(
      await prepareAntigravityAccountForLaunch({
        launchAgent: 'antigravity',
        command: recode.agyPath,
        env: recode.shellEnv
      })
    ).toBeUndefined()

    // Fork / conversation copy explicitly refuses before spawning or touching canonical files.
    const connectSpy = vi.fn()
    await expect(
      copyAcpConversation(
        {
          spec: ANTIGRAVITY_LAUNCH_SPEC,
          dataDirectory: recode.dataDir,
          readLaunch: async () => ({
            ...invocation,
            args: invocation.spec.args({ fullAccess: false, pluginDirs: [] }),
            cwd: recode.root,
            fullAccess: false,
            resume: null
          }),
          connect: connectSpy
        },
        {
          identity: {
            sessionId: 'chat-leftover',
            workspaceId: 'w1',
            hostId: 'local',
            agent: 'antigravity',
            providerHandle: null
          },
          providerSessionId: convId,
          accountHome: antigravityHostAccountHome(recode.homeDir)
        },
        { track: () => {} }
      )
    ).rejects.toThrow(new AgentConversationCopyError(RECODE_COPY_UNSUPPORTED_MESSAGE))
    expect(connectSpy).not.toHaveBeenCalled()
    expect(await readFile(canonicalDb, 'utf8')).toBe('canonical-db-bytes')

    // Direct store hook defense-in-depth also refuses copy and skips slot creation.
    expect(
      await ANTIGRAVITY_SESSION_STORE_HOOKS.prepareSessionStore!({
        sessionId: 'chat-direct-hook',
        dataDirectory: recode.dataDir,
        env: recode.shellEnv,
        assertCurrent: () => {}
      })
    ).toBeUndefined()
    await expect(
      ANTIGRAVITY_SESSION_STORE_HOOKS.prepareCopyStore!({
        dataDirectory: recode.dataDir,
        sourceSessionId: 'chat-leftover',
        providerSessionId: convId,
        env: recode.shellEnv,
        assertCurrent: () => {}
      })
    ).rejects.toThrow(RECODE_COPY_UNSUPPORTED_MESSAGE)
  })

  it('safely rejects pre-existing Orca-owned pins and slot-only conversations without mutating old data', async () => {
    const recode = await createFakeRecodeHost()

    // Pre-existing Orca-owned pin: rejected without writing or deleting files in orcaHome.
    const orcaHome = antigravityAgyOrcaAccountHome(recode.dataDir)
    const orcaSentinel = join(recode.dataDir, 'antigravity-agy-chat', 'keep.txt')
    await mkdir(join(recode.dataDir, 'antigravity-agy-chat'), { recursive: true })
    await writeFile(orcaSentinel, 'keep-orca-home')
    const orcaInvocation = await resolveAcpLaunchInvocation(ANTIGRAVITY_LAUNCH_SPEC, orcaHome, {
      resolveEnvironment: async () => recode.shellEnv,
      resolveCommand: () => recode.agyPath,
      dataDirectory: recode.dataDir
    })
    await expect(
      prepareAcpLaunch(
        async () => ({
          ...orcaInvocation,
          args: orcaInvocation.spec.args({ fullAccess: false, pluginDirs: [] })
        }),
        () => {}
      )
    ).rejects.toThrow(RECODE_ORCA_HOME_UNSUPPORTED_MESSAGE)
    expect(await readFile(orcaSentinel, 'utf8')).toBe('keep-orca-home')

    // Pre-existing slot-only conversation DB: rejected read-only without modifying/deleting slot.
    const slotOnlyConv = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const slotDir = antigravitySessionSlotDir(recode.dataDir, 'chat-slot-only')
    const slotDb = join(slotDir, 'conversations', `${slotOnlyConv}.db`)
    await mkdir(join(slotDir, 'conversations'), { recursive: true })
    await writeFile(slotDb, 'slot-only-db')
    const slotInvocation = await resolveAcpLaunchInvocation(
      ANTIGRAVITY_LAUNCH_SPEC,
      antigravityHostAccountHome(recode.homeDir),
      {
        chat: 'chat-slot-only',
        resumeNativeId: slotOnlyConv,
        resolveEnvironment: async () => recode.shellEnv,
        resolveCommand: () => recode.agyPath,
        dataDirectory: recode.dataDir
      }
    )
    await expect(
      prepareAcpLaunch(
        async () => ({
          ...slotInvocation,
          args: slotInvocation.spec.args({ fullAccess: false, pluginDirs: [] })
        }),
        () => {}
      )
    ).rejects.toThrow(RECODE_SLOT_ONLY_CONVERSATION_MESSAGE)
    expect(await readFile(slotDb, 'utf8')).toBe('slot-only-db')
  })

  it('passes runtime probe against real RC-69702-00 Recode fixture and degrades discovery, naming, and inactive usage cleanly', async () => {
    const recode = await createFakeRecodeHost()
    const sentinel = join(recode.canonicalAppDataDir, 'keep-canonical.txt')
    await writeFile(sentinel, 'do-not-delete')

    // Prove the fake Recode fixture actually rejects --gemini-dir and --app-data-dir with RC-69702-00.
    for (const flagArgs of [
      ['acp', '--gemini-dir', join(recode.root, 'x')],
      ['acp', '--app-data-dir', 'sample']
    ]) {
      const failure = await execFileAsync(recode.agyPath, flagArgs, { env: recode.shellEnv }).then(
        () => null,
        (err: NodeJS.ErrnoException & { stderr?: string }) => err
      )
      expect(failure?.code).toBe(1)
      expect(failure?.stderr).toContain('RC-69702-00')
    }

    // Real runtime probe (initialize + session/list) succeeds without RC-69702-00 and keeps canonical intact.
    expect(
      await checkAntigravityHostAcp(
        {
          command: recode.agyPath,
          env: recode.shellEnv,
          envToDelete: [],
          homePath: recode.homeDir,
          stateDirectory: recode.dataDir
        },
        { sessions: true, start: true }
      )
    ).toBe('ready')
    expect(
      await antigravityAgySignIn({
        command: recode.agyPath,
        env: recode.shellEnv,
        envToDelete: [],
        homePath: recode.homeDir,
        stateDirectory: recode.dataDir,
        settings: {},
        startsProgram: true
      })
    ).toBe('signedIn')
    expect(await readFile(sentinel, 'utf8')).toBe('do-not-delete')

    // Model catalog probe runs `agy models` directly (no session/new, no dir flags); direct session discovery still rejects.
    const connectSession = vi.fn()
    const probe = createAcpModelCatalogProbe(ANTIGRAVITY_LAUNCH_SPEC, {
      resolveEnvironment: async () => recode.shellEnv,
      resolveCommand: () => recode.agyPath,
      dataDirectory: recode.dataDir,
      connectSession
    })
    const discovered = await probe(antigravityHostAccountHome(recode.homeDir))
    expect(discovered.models.some((model) => model.id === 'gemini-4-neon')).toBe(true)
    expect(connectSession).not.toHaveBeenCalled()
    await expect(
      agySessionModelDiscovery().argsInSessionFolder!(recode.dataDir, ['acp'], recode.shellEnv)
    ).rejects.toThrow(RECODE_MODEL_DISCOVERY_UNSUPPORTED_MESSAGE)

    // At-rest slash commands degrade cleanly without spawning.
    const commandConnect = vi.fn()
    const commands = new AcpAtRestCommandCatalog(ANTIGRAVITY_LAUNCH_SPEC, {
      resolveWorkspacePath: async () => recode.root,
      resolveEnvironment: async () => recode.shellEnv,
      resolveCommand: () => recode.agyPath,
      dataDirectory: recode.dataDir,
      connect: commandConnect
    })
    try {
      const record = agentSessionRecordFixture({
        sessionId: 'chat-at-rest-commands',
        provider: 'antigravity',
        accountHome: antigravityHostAccountHome(recode.homeDir)
      })
      expect(await commands.settled(record, 5_000, true)).toBeUndefined()
      expect(commands.snapshot(record)).toMatchObject({
        commands: undefined,
        commandsPending: false,
        retryableFailure: false
      })
      expect(commandConnect).not.toHaveBeenCalled()
    } finally {
      await commands.closeAll()
    }

    // Host Google account switching is disabled for Recode-managed chats.
    expect(
      await hostAntigravityChatCanSwitchAccount(
        agentSessionRecordFixture({
          sessionId: 'chat-switch-check',
          provider: 'antigravity',
          accountHome: antigravityHostAccountHome(recode.homeDir)
        }),
        undefined
      )
    ).toBe(false)

    // Chat naming skips cleanly without spawning dir flags or deleting canonical storage.
    const namingConnect = vi.fn()
    const namingTasks = new AcpTextTasks({
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      dataDirectory: recode.dataDir,
      textTaskLaunch: {
        resolveEnvironment: async () => recode.shellEnv,
        resolveCommand: () => recode.agyPath,
        dataDirectory: recode.dataDir
      },
      connect: namingConnect
    })
    expect(
      await namingTasks.generate({
        agent: 'antigravity',
        accountHome: antigravityHostAccountHome(recode.homeDir),
        prompt: 'Name this chat'
      })
    ).toBeNull()
    expect(namingConnect).not.toHaveBeenCalled()
    expect(await readFile(sentinel, 'utf8')).toBe('do-not-delete')

    // Inactive Google account usage skips cleanly without creating private HOME or running agy.
    const usageRun = vi.fn()
    const runner: HostAntigravityRunner = {
      program: recode.agyPath,
      homePath: recode.homeDir,
      env: recode.shellEnv,
      platform: process.platform,
      run: usageRun,
      verifyVersion: vi.fn(async () => ({ supported: true as const, version: '1.5.17' }))
    }
    const usageRoot = join(recode.dataDir, 'inactive-usage-test')
    const usageOutcome = await fetchInactiveAntigravityAccountUsage(
      {
        id: 'acct-inactive',
        credentials: JSON.stringify({
          auth_method: 'consumer',
          token: { access_token: 'a', refresh_token: 'r', expiry: '2026-01-01T00:00:00Z' }
        })
      },
      runner,
      { usageRootDir: usageRoot }
    )
    expect(usageOutcome).toEqual({ kind: 'skipped' })
    expect(usageRun).not.toHaveBeenCalled()
    await expect(lstat(usageRoot)).rejects.toThrow()
  })

  it('prefers canonical transcripts over empty/stale slots in Recode mode and resolves subagent brain via ~/.gemini symlink', async () => {
    const recode = await createFakeRecodeHost()
    profileUserDataOverride.path = recode.dataDir
    const convId = '99999999-1111-4222-8333-444444444444'
    const sessionId = 'chat-transcript-priority'

    const canonicalLogs = join(
      recode.canonicalAppDataDir,
      'brain',
      convId,
      '.system_generated',
      'logs'
    )
    const slotLogs = join(
      antigravitySessionSlotDir(recode.dataDir, sessionId),
      'brain',
      convId,
      '.system_generated',
      'logs'
    )
    await mkdir(canonicalLogs, { recursive: true })
    await mkdir(slotLogs, { recursive: true })
    await writeFile(
      join(canonicalLogs, 'transcript_full.jsonl'),
      '{"step_index":2,"canonical":true}\n'
    )
    await writeFile(join(slotLogs, 'transcript_full.jsonl'), '{"step_index":1,"staleSlot":true}\n')

    const accountHome = antigravityHostAccountHome(recode.homeDir)
    const imported = await findAntigravitySessionTranscript({
      sessionId,
      providerSessionId: convId,
      accountHome,
      launchEnv: recode.shellEnv,
      dataDirectory: recode.dataDir
    })
    expect(imported).toBe(
      join(
        recode.canonicalGeminiDir,
        'antigravity-cli',
        'brain',
        convId,
        '.system_generated',
        'logs',
        'transcript_full.jsonl'
      )
    )

    const record = agentSessionConversationView(
      agentSessionRecordFixture({
        sessionId,
        provider: 'antigravity',
        accountHome
      })
    )
    const discovered = await findAntigravityTranscriptSource(
      record,
      convId,
      new AbortController().signal
    )
    expect(discovered.kind).toBe('found')
    if (discovered.kind === 'found') {
      expect(discovered.source.isTopPriority).toBe(true)
      expect(discovered.source.files).toEqual([
        join(
          recode.canonicalGeminiDir,
          'antigravity-cli',
          'brain',
          convId,
          '.system_generated',
          'logs',
          'transcript_full.jsonl'
        )
      ])
    }

    // Standard mode keeps upstream slot-first transcript priority unchanged.
    const std = await createStandardHost()
    profileUserDataOverride.path = std.dataDir
    const stdCanonicalLogs = join(
      std.canonicalAppDataDir,
      'brain',
      convId,
      '.system_generated',
      'logs'
    )
    const stdSlotLogs = join(
      antigravitySessionSlotDir(std.dataDir, sessionId),
      'brain',
      convId,
      '.system_generated',
      'logs'
    )
    await mkdir(stdCanonicalLogs, { recursive: true })
    await mkdir(stdSlotLogs, { recursive: true })
    await writeFile(join(stdCanonicalLogs, 'transcript_full.jsonl'), '{"step_index":1}\n')
    await writeFile(join(stdSlotLogs, 'transcript_full.jsonl'), '{"step_index":2}\n')
    const stdAccountHome = antigravityHostAccountHome(std.homeDir)
    expect(
      await findAntigravitySessionTranscript({
        sessionId,
        providerSessionId: convId,
        accountHome: stdAccountHome,
        launchEnv: std.shellEnv,
        dataDirectory: std.dataDir
      })
    ).toBe(join(stdSlotLogs, 'transcript_full.jsonl'))
    const stdDiscovered = await findAntigravityTranscriptSource(
      agentSessionConversationView(
        agentSessionRecordFixture({
          sessionId,
          provider: 'antigravity',
          accountHome: stdAccountHome
        })
      ),
      convId,
      new AbortController().signal
    )
    expect(stdDiscovered.kind).toBe('found')
    if (stdDiscovered.kind === 'found') {
      expect(stdDiscovered.source.files).toEqual([join(stdSlotLogs, 'transcript_full.jsonl')])
    }

    // Subagent brain path on flag-free Recode launch args resolves through ~/.gemini symlink to Recode harness.
    const brainDir = resolveAntigravityBrainDir({
      args: ['acp', '--dangerously-skip-permissions'],
      env: recode.shellEnv
    })
    expect(brainDir).toBe(join(recode.canonicalGeminiDir, 'antigravity-cli', 'brain'))
    expect(await realpath(brainDir)).toBe(await realpath(join(recode.canonicalAppDataDir, 'brain')))
  })
})
