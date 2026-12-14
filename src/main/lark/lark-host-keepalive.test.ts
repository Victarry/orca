import { describe, expect, it, vi } from 'vitest'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { LarkWsConnectionState } from './lark-ws-manager'
import { larkConnectorsKeepHostBusy, type LarkKeepaliveRuntime } from './lark-host-keepalive'
import { LarkReplyDrainer, larkReplyAccount } from './lark-reply-drainer'
import { LarkStateStore } from './lark-state-store'
import type { LarkRestClient } from './lark-rest-client'

function makeRuntime(
  wsStates: Record<string, LarkWsConnectionState> = {},
  pendingOutbox = false
): LarkKeepaliveRuntime {
  return {
    larkHost: {
      wsManager: {
        connectedAppIds: () => Object.keys(wsStates),
        getConnectionState: (appId) => wsStates[appId] ?? 'disconnected'
      },
      bridge: {
        drainer: {
          hasPendingOutbox: () => pendingOutbox
        }
      }
    }
  }
}

describe('larkConnectorsKeepHostBusy', () => {
  it('returns false when the Lark connector switch is off even with active bots or sockets', () => {
    const runtime = makeRuntime({ cli_1: 'connected' }, true)
    const store = {
      getBots: () => [{ paused: false, larkApps: [{ appId: 'cli_1', region: 'feishu' as const }] }]
    }
    expect(larkConnectorsKeepHostBusy(runtime, store, () => false)).toBe(false)
  })

  it('returns true when any unpaused bot has configured larkApps even if larkHost is not mounted yet', () => {
    const store = {
      getBots: () => [
        { paused: true, larkApps: [{ appId: 'cli_paused', region: 'feishu' as const }] },
        { paused: false, larkApps: [{ appId: 'cli_active', region: 'feishu' as const }] }
      ]
    }
    expect(larkConnectorsKeepHostBusy({ larkHost: null }, store, () => true)).toBe(true)
  })

  it('returns false for paused bots when no socket is active and no outbox is pending', () => {
    const store = {
      getBots: () => [
        { paused: true, larkApps: [{ appId: 'cli_paused', region: 'feishu' as const }] }
      ]
    }
    expect(
      larkConnectorsKeepHostBusy(makeRuntime({ cli_paused: 'disconnected' }), store, () => true)
    ).toBe(false)
    expect(
      larkConnectorsKeepHostBusy(makeRuntime({ cli_paused: 'failed' }), store, () => true)
    ).toBe(false)
  })

  it('returns true while WS is connecting, connected, or reconnecting', () => {
    const emptyStore = { getBots: () => [] }
    expect(
      larkConnectorsKeepHostBusy(makeRuntime({ cli_1: 'connecting' }), emptyStore, () => true)
    ).toBe(true)
    expect(
      larkConnectorsKeepHostBusy(makeRuntime({ cli_1: 'connected' }), emptyStore, () => true)
    ).toBe(true)
    expect(
      larkConnectorsKeepHostBusy(makeRuntime({ cli_1: 'reconnecting' }), emptyStore, () => true)
    ).toBe(true)
  })

  it('returns true while LarkReplyDrainer has in-flight or retry-scheduled outbox work', async () => {
    const appId = 'cli_a1b2c3d4e5f60001'
    const account = larkReplyAccount(appId)
    let releaseRead!: () => void
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    let readCalls = 0
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      readOwed: async () => {
        readCalls += 1
        if (readCalls === 1) {
          await readGate
          return [
            {
              account,
              deliveryId: 'om_1',
              conversation: { source: 'lark', externalId: `${appId}:oc_dm_1` },
              sessionId: 'sess_1',
              epoch: 'ep_1',
              messageId: 'msg_1',
              queued: false,
              fill: {
                outcome: 'answered',
                prose: 'hello',
                answerDeliveryId: 'ans_1',
                filledAt: 1_700_000_000_000
              }
            }
          ]
        }
        return []
      },
      fillOutcomes: async () => true,
      sent: async () => undefined
    }
    const drainer = new LarkReplyDrainer({
      stateStore: new LarkStateStore(':memory:'),
      getClient: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal rest client stub for drainer failure path
        ({
          sendMessage: async () => {
            throw new Error('transient network failure')
          }
        }) as unknown as LarkRestClient,
      listConnectedAppIds: () => [appId],
      getBotNameForApp: () => 'Scout',
      replyInThreadDisabled: new Set(),
      recallStatusCard: async () => undefined,
      retryBaseMs: 60_000,
      replyJournal: () => journal
    })

    try {
      const runtime: LarkKeepaliveRuntime = {
        larkHost: {
          wsManager: {
            connectedAppIds: () => [],
            getConnectionState: () => 'disconnected'
          },
          bridge: { drainer }
        }
      }
      const emptyStore = { getBots: () => [] }

      expect(larkConnectorsKeepHostBusy(runtime, emptyStore, () => true)).toBe(false)

      const drainPromise = drainer.drain(appId)
      expect(larkConnectorsKeepHostBusy(runtime, emptyStore, () => true)).toBe(true)

      releaseRead()
      await drainPromise
      // Delivery failed -> retry timer armed -> still busy until stopped/delivered.
      expect(larkConnectorsKeepHostBusy(runtime, emptyStore, () => true)).toBe(true)

      drainer.stop()
      expect(larkConnectorsKeepHostBusy(runtime, emptyStore, () => true)).toBe(false)
    } finally {
      drainer.stop()
      warnSpy.mockRestore()
    }
  })
})
