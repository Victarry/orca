import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installLarkHost } from './lark-host-install'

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

  it('does not publish a stale instance if toggled OFF->ON mid-start (P1 #12)', async () => {
    let enabled = true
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
    const published: (InstanceType<typeof LarkHostService> | null)[] = []
    const installed = installLarkHost({
      deps: {
        userDataPath: '/unused',
        getBots: () => [],
        seam: () => null,
        host: () => ({})
      },
      onInstance: (service) => published.push(service),
      isEnabled: () => enabled,
      loadService: async () => ({ LarkHostService: ToggleService })
    })
    await vi.waitFor(() => expect(startCount).toBe(1))
    // Disable before first start finishes -> first instance must be stopped and unpublished.
    enabled = false
    releaseFirst()
    await vi.waitFor(() => expect(stoppedInstances).toContain(1))
    expect(published.at(-1)).toBeNull()
    installed.stop()
  })
})
