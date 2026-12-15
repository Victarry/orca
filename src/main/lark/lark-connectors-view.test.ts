import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { botConnectorServices, formatBotConnectors } from '../../shared/bots/bot-connectors-view'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_CONNECTORS_METHOD } from '../runtime/rpc/methods/bots-connectors'
import { readLocalLarkConnectors } from './lark-connectors-view'
import type { LarkAppRuntimeState, LarkHostService } from './lark-host-service'
import type { LarkRestClient } from './lark-rest-client'

const readBotTurnMock = vi.hoisted(() => vi.fn())
const sessionBotMap = vi.hoisted(() => new Map<string, string>())

vi.mock('../runtime/rpc/methods/orchestration/messaging/bot-recipient', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readBotTurn: readBotTurnMock
}))
vi.mock('../bots/bot-session-tabs', () => ({
  botOfSession: (bots: { list: () => Bot[] }, sessionId: string) => {
    const id = sessionBotMap.get(sessionId)
    return id ? (bots.list().find((entry) => entry.id === id) ?? null) : null
  }
}))
vi.mock('../bots/bot-local-sign-ins', () => ({ readGhSignIn: async () => 'signed-out' }))
vi.mock('../google/google-connect-slot', () => ({ resolveGoogleConnect: async () => null }))
vi.mock('../plane/plane-api-client', () => ({
  getPlaneStatus: async () => ({ connected: false, sites: [] })
}))

const APP_ID = 'cli_aabbccddeeff0011'
const APP_ID_B = 'cli_9999888877776666'
const BOT_SESSION = '55555555-5555-4555-8555-555555555555'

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
  vi.clearAllMocks()
  sessionBotMap.clear()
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
        autoReplyChatIds: [],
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
        autoReplyChatIds: [],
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

  it('Item C: formal bots.connectors RPC hides unrelated Apps, ownerOpenId, and 50-chat directory on non-owner restricted turns while keeping owner full view', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const bot: Bot = {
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
      larkApps: [
        { appId: APP_ID, region: 'feishu' },
        { appId: APP_ID_B, region: 'lark' }
      ]
    }
    sessionBotMap.set(BOT_SESSION, bot.id)
    const apps: LarkAppRuntimeState[] = [
      {
        appId: APP_ID,
        region: 'feishu',
        botId: bot.id,
        ownerOpenId: 'ou_secret_owner_A',
        wsState: 'connected',
        autoReplyChatIds: [],
        wsHistory: [],
        apiErrors: []
      },
      {
        appId: APP_ID_B,
        region: 'lark',
        botId: bot.id,
        ownerOpenId: 'ou_secret_owner_B',
        wsState: 'connected',
        autoReplyChatIds: [],
        wsHistory: [],
        apiErrors: []
      }
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test client stub implements only listChats and getChatInfo.
    const clientA = {
      listChats: vi.fn(async () => ({
        items: [
          { chatId: 'oc_secret_exec', name: 'Exec Private' },
          { chatId: 'oc_group_A', name: 'Group A' }
        ],
        hasMore: false
      })),
      getChatInfo: vi.fn(async (chatId: string) => ({ chatId, name: `Chat ${chatId}` }))
    } as unknown as LarkRestClient
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test client stub implements only listChats and getChatInfo.
    const clientB = {
      listChats: vi.fn(async () => ({
        items: [{ chatId: 'oc_other_app_chat', name: 'Other App Chat' }],
        hasMore: false
      })),
      getChatInfo: vi.fn(async (chatId: string) => ({ chatId, name: `Other ${chatId}` }))
    } as unknown as LarkRestClient
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host stub implements only methods exercised by bots.connectors.
    const larkHost = {
      listAppStates: vi.fn(async () => apps),
      getRestClient: vi.fn((appId: string) => (appId === APP_ID ? clientA : clientB)),
      stateStore: {
        getThread: () => null,
        getMessage: () => null,
        hasAuthorizedDmMember: () => false
      }
    } as unknown as LarkHostService

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: formal RPC test context stub.
    const ctx = {
      caller: { kind: 'desktop' },
      runtime: {
        bots: { assertEnabled: () => {}, enabled: () => true, list: () => [bot] },
        getConnectorCloud: () => null,
        lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
        linearStatus: async () => ({ connected: false }),
        servesWithoutWindow: () => false,
        getOrchestrationDb: () => null,
        larkHost,
        ensureLarkHost: async () => larkHost
      },
      orchestrationCaller: {
        sessionId: BOT_SESSION,
        orcaSessionId: BOT_SESSION,
        address: `orca_session_id:${BOT_SESSION}`,
        terminalHandle: null,
        paneKey: 'pane-bot',
        workspaceId: 'folder-1'
      }
    } as unknown as RpcContext

    // 1. Non-owner thread-woken turn: ONLY APP_ID + omt_A thread ref, ZERO listChats calls, ZERO APP_ID_B, ZERO ownerOpenId!
    readBotTurnMock.mockResolvedValueOnce({
      turn: {
        askers: [{ kind: 'person', source: 'lark', userId: 'ou_member', role: 'member' }],
        typedByOwner: false,
        automationRun: false,
        readBack: false,
        wokenAt: {
          source: 'lark',
          placeId: 'oc_group_A',
          messageRef: `lark:${APP_ID}:oc_group_A:om_wake`
        }
      },
      conversation: { source: 'lark', externalId: `${APP_ID}:omt_A` }
    })
    const threadView = await BOT_CONNECTORS_METHOD.handler({ callerSessionId: BOT_SESSION }, ctx)
    expect(clientA.listChats).not.toHaveBeenCalled()
    expect(clientB.listChats).not.toHaveBeenCalled()
    expect(threadView.workspaces).toEqual([
      {
        ref: `lark:${APP_ID}`,
        source: 'lark',
        label: `${APP_ID} (feishu)`,
        places: [{ ref: `lark:${APP_ID}:omt_A`, label: 'Thread omt_A' }]
      }
    ])
    const renderedThread = formatBotConnectors(threadView)
    expect(renderedThread).not.toContain('oc_secret_exec')
    expect(renderedThread).not.toContain('oc_group_A')
    expect(renderedThread).not.toContain(APP_ID_B)
    expect(renderedThread).not.toContain('ou_secret_owner_A')

    // 2. Non-owner chat-woken turn: ONLY APP_ID + waking chat via getChatInfo, still ZERO listChats calls!
    readBotTurnMock.mockResolvedValueOnce({
      turn: {
        askers: [{ kind: 'person', source: 'lark', userId: 'ou_member', role: 'member' }],
        typedByOwner: false,
        automationRun: false,
        readBack: false,
        wokenAt: {
          source: 'lark',
          placeId: 'oc_dm_1',
          messageRef: `lark:${APP_ID}:oc_dm_1:om_dm`
        }
      },
      conversation: { source: 'lark', externalId: `${APP_ID}:oc_dm_1` }
    })
    const chatView = await BOT_CONNECTORS_METHOD.handler({ callerSessionId: BOT_SESSION }, ctx)
    expect(clientA.listChats).not.toHaveBeenCalled()
    expect(chatView.workspaces).toEqual([
      {
        ref: `lark:${APP_ID}`,
        source: 'lark',
        label: `${APP_ID} (feishu)`,
        places: [{ ref: `lark:${APP_ID}:oc_dm_1`, label: 'Chat oc_dm_1' }]
      }
    ])

    // 3. Owner turn: sees BOTH Apps, ownerOpenId, and full listChats directories!
    readBotTurnMock.mockResolvedValueOnce({
      turn: { askers: [], typedByOwner: true, automationRun: false, readBack: false },
      conversation: null
    })
    const ownerView = await BOT_CONNECTORS_METHOD.handler({ callerSessionId: BOT_SESSION }, ctx)
    expect(clientA.listChats).toHaveBeenCalledTimes(1)
    expect(clientB.listChats).toHaveBeenCalledTimes(1)
    expect(ownerView.workspaces.map((w) => w.ref)).toEqual([`lark:${APP_ID}`, `lark:${APP_ID_B}`])
    expect(ownerView.workspaces[0]?.places?.map((p) => p.ref)).toEqual([
      `lark:${APP_ID}:owner`,
      `lark:${APP_ID}:oc_secret_exec`,
      `lark:${APP_ID}:oc_group_A`
    ])
  })
})
