import { afterEach, describe, expect, it, vi } from 'vitest'
import { botConnectorServices, formatBotConnectors } from '../../shared/bots/bot-connectors-view'
import { readLocalLarkConnectors } from './lark-connectors-view'
import type { LarkAppRuntimeState, LarkHostService } from './lark-host-service'
import type { LarkRestClient } from './lark-rest-client'

const APP_ID = 'cli_aabbccddeeff0011'

const BASE_BOT = {
  slack: null,
  slackApps: [],
  linear: null,
  linearWorkspaces: [],
  github: null,
  google: false,
  googleAccounts: [],
  plane: false
}

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.ORCA_TEST_LARK_CONNECTOR
})

describe('readLocalLarkConnectors and bot-connectors-view offline Lark exposure', () => {
  it('exposes Feishu / Lark service and workspace refs even without Orca Cloud', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const apps: LarkAppRuntimeState[] = [
      {
        appId: APP_ID,
        region: 'feishu',
        botId: 'bot-1',
        ownerOpenId: 'ou_owner_42',
        wsState: 'connected',
        wsHistory: [],
        apiErrors: []
      }
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only implements listChats.
    const client = {
      listChats: vi.fn(async () => ({
        items: [
          { chatId: 'oc_eng', name: 'Engineering' },
          { chatId: 'oc_ops', name: 'Ops Alerts' }
        ],
        hasMore: false
      }))
    } as unknown as LarkRestClient
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only implements listAppStates and getRestClient.
    const larkHost = {
      listAppStates: vi.fn(async () => apps),
      getRestClient: vi.fn(() => client)
    } as unknown as LarkHostService

    const localLark = await readLocalLarkConnectors(
      { larkHost, ensureLarkHost: async () => larkHost },
      'bot-1'
    )
    expect(localLark).not.toBeNull()
    expect(localLark?.workspaces).toEqual([
      {
        ref: `lark:${APP_ID}`,
        source: 'lark',
        label: `${APP_ID} (feishu, owner ou_owner_42)`,
        places: [
          { ref: `lark:${APP_ID}:owner`, label: 'Owner (ou_owner_42)' },
          { ref: `lark:${APP_ID}:oc_eng`, label: 'Engineering' },
          { ref: `lark:${APP_ID}:oc_ops`, label: 'Ops Alerts' }
        ]
      }
    ])

    // Without Orca Cloud (cloud = undefined), Feishu / Lark still renders as Connected + lists refs.
    const services = botConnectorServices(
      BASE_BOT,
      { gh: 'signed-out', linear: false, lark: localLark!.signIn },
      undefined
    )
    const larkRow = services.find((entry) => entry.source === 'lark')
    expect(larkRow).toMatchObject({
      source: 'lark',
      tool: 'orca lark',
      actsAs: 'bot',
      signedIn: true,
      wakes: true
    })
    const formatted = formatBotConnectors({
      bot: 'OpsBot',
      services,
      workspaces: localLark!.workspaces
    })
    expect(formatted).toContain('Feishu / Lark: `orca lark`, as OpsBot. Connected.')
    expect(formatted).toContain(`lark:${APP_ID}`)
    expect(formatted).toContain(`lark:${APP_ID}:oc_eng`)
  })

  it('degrades gracefully when listChats exceeds the timeout without blocking', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const apps: LarkAppRuntimeState[] = [
      {
        appId: APP_ID,
        region: 'lark',
        botId: 'bot-1',
        ownerOpenId: 'ou_owner_99',
        wsState: 'connected',
        wsHistory: [],
        apiErrors: []
      }
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only implements listChats.
    const slowClient = {
      listChats: vi.fn(() => new Promise(() => {}))
    } as unknown as LarkRestClient
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only implements listAppStates and getRestClient.
    const larkHost = {
      listAppStates: vi.fn(async () => apps),
      getRestClient: vi.fn(() => slowClient)
    } as unknown as LarkHostService

    const localLark = await readLocalLarkConnectors(
      { larkHost, ensureLarkHost: async () => larkHost },
      'bot-1',
      { chatTimeoutMs: 25 }
    )
    expect(localLark?.signIn.apps).toEqual([
      { appId: APP_ID, region: 'lark', wsState: 'connected', ownerOpenId: 'ou_owner_99' }
    ])
    expect(localLark?.workspaces[0]?.places).toEqual([
      { ref: `lark:${APP_ID}:owner`, label: 'Owner (ou_owner_99)' }
    ])
  })
})
