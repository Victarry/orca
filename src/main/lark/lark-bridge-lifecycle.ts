// Per-app monotonic generation & AbortController lifecycle tracking for LarkBridge.
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router'

export type LarkAppLifecycle = {
  controller: AbortController
  client: LarkRestClient
  generation: number
}

export class LarkAppLifecycleRegistry {
  private readonly lifecycles = new Map<string, LarkAppLifecycle>()
  private nextGeneration = 1

  constructor(
    private readonly getClient: (appId: string) => LarkRestClient | null,
    private readonly isAuthorizedStillValid?: (routed: LarkRoutedMessage) => boolean
  ) {}

  ensure(appId: string, client: LarkRestClient): LarkAppLifecycle {
    const existing = this.lifecycles.get(appId)
    if (existing && existing.client === client && !existing.controller.signal.aborted) {
      return existing
    }
    existing?.controller.abort()
    const created: LarkAppLifecycle = {
      controller: new AbortController(),
      client,
      generation: this.nextGeneration++
    }
    this.lifecycles.set(appId, created)
    return created
  }

  clear(appId: string): void {
    const lifecycle = this.lifecycles.get(appId)
    if (lifecycle) {
      lifecycle.controller.abort()
      this.lifecycles.delete(appId)
    }
  }

  clearAll(): void {
    for (const lifecycle of this.lifecycles.values()) {
      lifecycle.controller.abort()
    }
    this.lifecycles.clear()
  }

  isStillActive(
    routed: LarkRoutedMessage,
    lifecycle: LarkAppLifecycle,
    expectedClient: LarkRestClient
  ): boolean {
    if (
      lifecycle.controller.signal.aborted ||
      this.lifecycles.get(routed.app.appId) !== lifecycle ||
      this.getClient(routed.app.appId) !== expectedClient
    ) {
      return false
    }
    return this.isAuthorizedStillValid ? this.isAuthorizedStillValid(routed) : true
  }

  getClientForTurn(appId: string, expectedGeneration?: number): LarkRestClient | null {
    const client = this.getClient(appId)
    if (!client) {
      return null
    }
    if (expectedGeneration === undefined) {
      return client
    }
    const lifecycle = this.lifecycles.get(appId)
    if (
      !lifecycle ||
      lifecycle.generation !== expectedGeneration ||
      lifecycle.controller.signal.aborted ||
      lifecycle.client !== client
    ) {
      return null
    }
    return client
  }
}
