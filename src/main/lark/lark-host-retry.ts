// Bounded exponential-backoff retry scheduler for per-app WS connections and credential syncs.
import { botLarkApps, type Bot } from '../../shared/bot-types'
import type { LarkAppCredential } from './lark-credential-store'

const CONNECT_RETRY_BASE_MS = 1_000
const CONNECT_RETRY_MAX_MS = 60_000
const DEFAULT_SYNC_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 120_000] as const

export function hasMissingBoundLarkApps(
  bots: readonly Bot[],
  loadedAppIds: ReadonlySet<string>
): boolean {
  return bots
    .filter((bot) => !bot.paused)
    .flatMap((bot) => botLarkApps(bot).map((ref) => ref.appId))
    .some((appId) => !loadedAppIds.has(appId))
}

export class LarkHostRetryScheduler {
  private readonly connectTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly connectAttempts = new Map<string, number>()
  private syncTimer: ReturnType<typeof setTimeout> | null = null
  private syncAttempt = 0

  constructor(
    private readonly options: {
      connectRetryBaseMs?: number
      syncRetryDelaysMs?: readonly number[]
      canRun: () => boolean
    }
  ) {}

  clearConnect(appId: string): void {
    clearTimeout(this.connectTimers.get(appId))
    this.connectTimers.delete(appId)
  }

  resetConnect(appId: string): void {
    this.clearConnect(appId)
    this.connectAttempts.delete(appId)
  }

  scheduleConnect(
    app: LarkAppCredential,
    shouldRetry: () => boolean,
    run: () => Promise<unknown>
  ): void {
    this.clearConnect(app.appId)
    const attempt = this.connectAttempts.get(app.appId) ?? 0
    this.connectAttempts.set(app.appId, attempt + 1)
    const baseMs = this.options.connectRetryBaseMs ?? CONNECT_RETRY_BASE_MS
    const delayMs = Math.min(CONNECT_RETRY_MAX_MS, baseMs * 2 ** attempt)
    const timer = setTimeout(() => {
      this.connectTimers.delete(app.appId)
      if (this.options.canRun() && shouldRetry()) {
        void run()
      }
    }, delayMs)
    timer.unref?.()
    this.connectTimers.set(app.appId, timer)
  }

  clearSync(): void {
    if (this.syncTimer !== null) {
      clearTimeout(this.syncTimer)
      this.syncTimer = null
    }
  }

  resetSync(): void {
    this.clearSync()
    this.syncAttempt = 0
  }

  scheduleSync(run: () => Promise<void>): void {
    if (!this.options.canRun()) {
      return
    }
    const delays =
      this.options.syncRetryDelaysMs && this.options.syncRetryDelaysMs.length > 0
        ? this.options.syncRetryDelaysMs
        : DEFAULT_SYNC_RETRY_DELAYS_MS
    if (this.syncAttempt >= delays.length) {
      return
    }
    this.clearSync()
    const delayMs = delays[this.syncAttempt]!
    this.syncAttempt += 1
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null
      if (!this.options.canRun()) {
        return
      }
      void run().catch((error: unknown) => {
        console.warn('[lark] sync retry failed', error)
        this.scheduleSync(run)
      })
    }, delayMs)
    this.syncTimer.unref?.()
  }

  clearAll(): void {
    this.resetSync()
    this.connectTimers.forEach((timer) => clearTimeout(timer))
    this.connectTimers.clear()
    this.connectAttempts.clear()
  }
}
