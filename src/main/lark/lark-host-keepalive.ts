// Keeps headless orcad alive across idle-stop timeouts while any Feishu/Lark connector is active.
import { botLarkApps, type Bot } from '../../shared/bot-types'
import { larkConnectorOn } from './lark-switch'
import type { LarkWsConnectionState } from './lark-ws-manager'

const ACTIVE_WS_STATES = new Set<LarkWsConnectionState>(['connecting', 'connected', 'reconnecting'])

export type LarkKeepaliveRuntime = {
  larkHost: {
    wsManager: {
      connectedAppIds: () => readonly string[]
      getConnectionState: (appId: string) => LarkWsConnectionState
    }
    bridge?: {
      drainer?: {
        hasPendingOutbox: () => boolean
      }
      hasPendingOutbox?: () => boolean
    }
  } | null
}

export type LarkKeepaliveStore = {
  getBots: () => readonly Pick<Bot, 'paused' | 'larkApps'>[]
}

export function larkConnectorsKeepHostBusy(
  runtime: LarkKeepaliveRuntime,
  store: LarkKeepaliveStore,
  isEnabled: () => boolean = larkConnectorOn
): boolean {
  if (!isEnabled()) {
    return false
  }
  if (store.getBots().some((bot) => !bot.paused && botLarkApps(bot).length > 0)) {
    return true
  }
  const host = runtime.larkHost
  if (!host) {
    return false
  }
  if (
    host.wsManager
      .connectedAppIds()
      .some((appId) => ACTIVE_WS_STATES.has(host.wsManager.getConnectionState(appId)))
  ) {
    return true
  }
  return (
    host.bridge?.hasPendingOutbox?.() === true || host.bridge?.drainer?.hasPendingOutbox() === true
  )
}
