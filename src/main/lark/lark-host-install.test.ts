import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCA_CLOUD_LARK_CONNECTOR_FLAG } from '../../shared/orca-profiles/orca-cloud-capabilities'
import { createDefaultLocalOrcaProfile } from '../../shared/orca-profiles/orca-profiles'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { LarkCredentialStore } from './lark-credential-store'
import { installLarkHost } from './lark-host-install'
import { LarkWsManager } from './lark-ws-manager'

const requireFromHere = createRequire(import.meta.url)

describe('installLarkHost (switch OFF dark & free)', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('creates no SQLite file and loads neither LarkHostService nor LarkWsClient while switch is OFF', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-switch-off-'))
    dirs.push(dir)

    const loadService = vi.fn(async () => import('./lark-host-service'))
    const instances: unknown[] = []

    const installed = installLarkHost({
      deps: {
        userDataPath: dir,
        getBots: () => [],
        seam: () => null,
        host: () => ({})
      },
      onInstance: (service) => instances.push(service),
      isEnabled: () => false,
      loadService
    })

    const ensured = await installed.ensureStarted()
    expect(ensured).toBeNull()
    expect(loadService).not.toHaveBeenCalled()
    expect(instances).toEqual([])
    expect(existsSync(join(dir, 'lark-state.json'))).toBe(false)
    expect(existsSync(join(dir, 'lark-state.sqlite'))).toBe(false)
    expect(Object.keys(requireFromHere.cache).some((id) => id.includes('lark-ws-client'))).toBe(
      false
    )

    installed.stop()
  })

  it('unpublishes a host whose startup failed so a later call can retry', async () => {
    let starts = 0
    const stops: number[] = []
    const { LarkHostService } = await import('./lark-host-service')
    class StubService extends LarkHostService {
      override async start(): Promise<void> {
        starts += 1
        if (starts === 1) {
          throw new Error('credential store unavailable')
        }
      }
      override stop(): void {
        stops.push(starts)
      }
    }
    const published: unknown[] = []
    const installed = installLarkHost({
      deps: {
        userDataPath: '/unused',
        credentialStore: undefined,
        getBots: () => [],
        seam: () => null,
        host: () => ({})
      },
      onInstance: (service) => published.push(service),
      isEnabled: () => true,
      loadService: async () => ({ LarkHostService: StubService })
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await installed.ensureStarted()).toBeNull()
    expect(stops).toEqual([1])
    expect(published.at(-1)).toBeNull()
    expect(await installed.ensureStarted()).toBeInstanceOf(StubService)
    installed.stop()
  })

  it('waits for in-flight start() across concurrent ensureStarted() callers', async () => {
    let releaseStart!: () => void
    const startGate = new Promise<void>((resolve) => {
      releaseStart = resolve
    })
    let started = false
    const { LarkHostService } = await import('./lark-host-service')
    class SlowService extends LarkHostService {
      override async start(): Promise<void> {
        await startGate
        started = true
      }
      override stop(): void {}
    }
    const loadService = vi.fn(async () => ({ LarkHostService: SlowService }))
    const installed = installLarkHost({
      deps: {
        userDataPath: '/unused',
        getBots: () => [],
        seam: () => null,
        host: () => ({})
      },
      onInstance: () => {},
      isEnabled: () => true,
      loadService
    })

    const p1 = installed.ensureStarted()
    const p2 = installed.ensureStarted()
    await Promise.resolve()
    expect(started).toBe(false)

    releaseStart()
    const [r1, r2] = await Promise.all([p1, p2])
    expect(started).toBe(true)
    expect(r1).toBeInstanceOf(SlowService)
    expect(r2).toBe(r1)
    expect(loadService).toHaveBeenCalledTimes(1)
    installed.stop()
  })

  it('automatically retries with bounded backoff after a transient startup failure without any new RPC (P1 #12)', async () => {
    let starts = 0
    const { LarkHostService } = await import('./lark-host-service')
    class TransientFailService extends LarkHostService {
      override async start(): Promise<void> {
        starts += 1
        if (starts === 1) {
          throw new Error('temporary credential read error')
        }
      }
      override stop(): void {}
    }
    const published: unknown[] = []
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const installed = installLarkHost({
      deps: {
        userDataPath: '/unused',
        getBots: () => [],
        seam: () => null,
        host: () => ({})
      },
      onInstance: (service) => published.push(service),
      isEnabled: () => true,
      retryDelaysMs: [15, 30],
      loadService: async () => ({ LarkHostService: TransientFailService })
    })

    // Do NOT call ensureStarted() again — verify the automatic retry timer recovers on its own.
    await vi.waitFor(
      () => {
        expect(starts).toBe(2)
        expect(published.at(-1)).toBeInstanceOf(TransientFailService)
      },
      { timeout: 2_000 }
    )
    installed.stop()
  })

  it('cancels pending startup retry timer when stopped (P1 #12)', async () => {
    let starts = 0
    let markFirstFail!: () => void
    const firstFailed = new Promise<void>((resolve) => {
      markFirstFail = resolve
    })
    const { LarkHostService } = await import('./lark-host-service')
    class AlwaysFailService extends LarkHostService {
      override async start(): Promise<void> {
        starts += 1
        if (starts === 1) {
          queueMicrotask(markFirstFail)
        }
        throw new Error('store down')
      }
      override stop(): void {}
    }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    try {
      const installed = installLarkHost({
        deps: {
          userDataPath: '/unused',
          getBots: () => [],
          seam: () => null,
          host: () => ({})
        },
        onInstance: () => {},
        isEnabled: () => true,
        retryDelaysMs: [40, 40],
        loadService: async () => ({ LarkHostService: AlwaysFailService })
      })
      await firstFailed
      // Advance slightly (below 40ms retry delay) to ensure the retry timer is armed, then stop.
      await vi.advanceTimersByTimeAsync(5)
      expect(starts).toBe(1)
      installed.stop()
      await vi.advanceTimersByTimeAsync(200)
      expect(starts).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not publish a stale instance if toggled OFF->ON mid-start (Item K / P1 #12)', async () => {
    const savedEnv = process.env.ORCA_TEST_LARK_CONNECTOR
    delete process.env.ORCA_TEST_LARK_CONNECTOR
    const identity = {
      userId: 'user_toggle',
      cloudProfileId: 'cloud_toggle',
      email: 'toggle@example.test',
      linkedAt: 1
    }
    const profile = { ...createDefaultLocalOrcaProfile(1), cloud: identity }
    const setSwitch = async (on: boolean) => {
      observeActiveTeamSession('/orca-toggle', profile.id, {
        accessToken: 'a',
        refreshToken: 'r',
        expiresAt: 2,
        identity,
        capabilities: { flags: { [ORCA_CLOUD_LARK_CONNECTOR_FLAG]: on }, refreshedAt: 1 }
      })
      await Promise.resolve()
    }
    initializeActiveTeamProfile('/orca-toggle', profile)
    await setSwitch(true)

    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let startCount = 0
    const stoppedInstances: number[] = []
    const { LarkHostService } = await import('./lark-host-service')
    class ToggleService extends LarkHostService {
      readonly id = ++startCount
      override async start(): Promise<void> {
        if (this.id === 1) {
          await firstGate
        }
      }
      override stop(): void {
        stoppedInstances.push(this.id)
      }
    }
    const published: (InstanceType<typeof ToggleService> | null)[] = []
    const installed = installLarkHost({
      deps: {
        userDataPath: '/unused',
        getBots: () => [],
        seam: () => null,
        host: () => ({})
      },
      onInstance: (service) => published.push(service instanceof ToggleService ? service : null),
      loadService: async () => ({ LarkHostService: ToggleService })
    })
    try {
      await vi.waitFor(() => expect(startCount).toBe(1))
      // Toggle OFF -> ON while start #1 is still suspended!
      await setSwitch(false)
      await setSwitch(true)
      // Start #2 completes immediately and publishes instance #2.
      await vi.waitFor(() => expect(startCount).toBe(2))
      await vi.waitFor(() => expect(published.at(-1)?.id).toBe(2))

      // Now start #1 resolves late: it MUST stop itself and NEVER overwrite instance #2!
      releaseFirst()
      await vi.waitFor(() => expect(stoppedInstances).toContain(1))
      expect(published.at(-1)?.id).toBe(2)
    } finally {
      installed.stop()
      observeActiveTeamSession('/orca-toggle', profile.id, undefined)
      if (savedEnv !== undefined) {
        process.env.ORCA_TEST_LARK_CONNECTOR = savedEnv
      }
    }
  })

  it('Item K: real LarkCredentialStore + LarkHostService + installLarkHost recovers automatically after transient non-ENOENT read error (#12)', async () => {
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plain) => Buffer.from(`enc:${plain}`, 'utf8'),
      decryptString: (cipher) => {
        const text = cipher.toString('utf8')
        if (!text.startsWith('enc:')) {
          throw new Error('corrupt')
        }
        return text.slice(4)
      }
    })
    const dir = mkdtempSync(join(tmpdir(), 'lark-cred-recover-'))
    dirs.push(dir)
    const credPath = join(dir, 'apps.enc')
    // Start with a directory at apps.enc -> real readFile throws EISDIR (non-ENOENT)!
    mkdirSync(credPath, { recursive: true })
    const store = new LarkCredentialStore(credPath)
    const connectSpy = vi.spyOn(LarkWsManager.prototype, 'connectApp').mockResolvedValue(true)
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const connected: unknown[] = []
    const installed = installLarkHost({
      deps: {
        userDataPath: dir,
        credentialStore: store,
        getBots: () => [
          {
            id: 'bot-1',
            name: 'OpsBot',
            hostId: 'local',
            folder: 'ops',
            folderWorkspaceId: 'folder-1',
            agent: 'codex',
            avatar: null,
            paused: false,
            notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
            members: [],
            slack: null,
            linear: null,
            github: null,
            chatSessionId: null,
            createdAt: 1,
            updatedAt: 1,
            larkApps: [{ appId: 'cli_aabbccddeeff0011', region: 'feishu' }]
          }
        ],
        seam: () => null,
        host: () => ({})
      },
      onInstance: (service) => {
        if (service) {
          connected.push(service)
        }
      },
      isEnabled: () => true,
      retryDelaysMs: [25, 25, 25]
    })

    try {
      // Wait for first attempt to fail on EISDIR (no apps connected yet).
      await vi.waitFor(() => expect(connected.length).toBeGreaterThanOrEqual(1))
      expect(connectSpy).not.toHaveBeenCalled()

      // Now repair storage (remove conflicting directory and write valid credential) — NO new RPC!
      rmSync(credPath, { recursive: true, force: true })
      await store.saveApp({
        appId: 'cli_aabbccddeeff0011',
        appSecret: 'sec_recovered',
        region: 'feishu',
        botId: 'bot-1'
      })

      // Bounded backoff retry automatically recovers and connects the app without any new RPC!
      await vi.waitFor(
        () =>
          expect(connectSpy).toHaveBeenCalledWith(
            expect.objectContaining({ appId: 'cli_aabbccddeeff0011' })
          ),
        { timeout: 2_000 }
      )
    } finally {
      installed.stop()
      vi.restoreAllMocks()
    }
  })
})
