// Lazy host installer for Feishu/Lark: zero SDK/SQLite work while OFF, bounded backoff retry on startup failure.
import type { LarkHostService, LarkHostServiceDeps } from './lark-host-service'
import { larkConnectorOn, onLarkConnectorSwitched } from './lark-switch'

export const DEFAULT_LARK_HOST_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 120_000] as const

export type InstallLarkHostOptions = {
  deps: LarkHostServiceDeps
  onInstance: (service: LarkHostService | null) => void
  isEnabled?: () => boolean
  retryDelaysMs?: readonly number[]
  loadService?: () => Promise<{
    LarkHostService: new (deps: LarkHostServiceDeps) => LarkHostService
  }>
}

export type InstalledLarkHost = {
  stop: () => void
  ensureStarted: () => Promise<LarkHostService | null>
}

export function installLarkHost(options: InstallLarkHostOptions): InstalledLarkHost {
  const isEnabled = options.isEnabled ?? options.deps.isEnabled ?? larkConnectorOn
  const load = options.loadService ?? (() => import('./lark-host-service'))
  const retryDelays =
    options.retryDelaysMs && options.retryDelaysMs.length > 0
      ? options.retryDelaysMs
      : DEFAULT_LARK_HOST_RETRY_DELAYS_MS

  let stopped = false
  let generation = 0
  let instance: LarkHostService | null = null
  let activating: Promise<LarkHostService | null> | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempt = 0

  const clearRetryTimer = (): void => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const scheduleRetry = (expectedGen: number): void => {
    if (stopped || !isEnabled() || instance !== null || expectedGen !== generation) {
      return
    }
    clearRetryTimer()
    const delayMs = retryDelays[Math.min(retryAttempt, retryDelays.length - 1)] ?? 120_000
    retryAttempt += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!stopped && isEnabled() && instance === null && expectedGen === generation) {
        void activate()
      }
    }, delayMs)
    retryTimer.unref?.()
  }

  const activate = (): Promise<LarkHostService | null> => {
    if (stopped || !isEnabled()) {
      return Promise.resolve(null)
    }
    if (activating) {
      return activating
    }
    if (instance) {
      return Promise.resolve(instance)
    }
    clearRetryTimer()
    const myGen = generation
    const currentPromise: Promise<LarkHostService | null> = load()
      .then(async ({ LarkHostService: ServiceCtor }) => {
        if (stopped || !isEnabled() || myGen !== generation) {
          return null
        }
        const created = new ServiceCtor({ ...options.deps, isEnabled })
        instance = created
        options.onInstance(created)
        try {
          await created.start()
        } catch (error) {
          if (instance === created) {
            instance = null
            options.onInstance(null)
          }
          created.stop()
          throw error
        }
        if (stopped || !isEnabled() || myGen !== generation || instance !== created) {
          if (instance === created) {
            instance = null
            options.onInstance(null)
          }
          created.stop()
          return null
        }
        retryAttempt = 0
        return created
      })
      .catch((error: unknown) => {
        console.warn('[lark] failed to initialize host service', error)
        scheduleRetry(myGen)
        return null
      })
      .finally(() => {
        if (activating === currentPromise) {
          activating = null
        }
      })
    activating = currentPromise
    return currentPromise
  }

  const unwatch = onLarkConnectorSwitched((on) => {
    if (on) {
      retryAttempt = 0
      void activate()
    } else {
      generation += 1
      clearRetryTimer()
      retryAttempt = 0
      activating = null
      if (instance) {
        const current = instance
        instance = null
        options.onInstance(null)
        current.stop()
      }
    }
  })

  if (isEnabled()) {
    void activate()
  }

  return {
    ensureStarted: activate,
    stop: () => {
      stopped = true
      generation += 1
      clearRetryTimer()
      activating = null
      unwatch()
      if (instance) {
        const current = instance
        instance = null
        options.onInstance(null)
        current.stop()
      }
    }
  }
}
