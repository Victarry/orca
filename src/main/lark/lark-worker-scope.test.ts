import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../shared/bot-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { RpcContext } from '../runtime/rpc/core'
import { LARK_CLI_RPC_METHODS } from './lark-cli-rpc'
import type { LarkHostService } from './lark-host-service'
import { parseStampedAskers } from './lark-worker-dispatch-caller'
import { deriveFrozenWorkerLarkScope, freezeLarkWorkerDispatchScope } from './lark-worker-scope'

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

const BOT_HOME_SESSION = '11111111-1111-4111-8111-111111111111'
const WORKER_SESSION = '22222222-2222-4222-8222-222222222222'
const APP_A = 'cli_aaaaaaaaaaaaaaaa'
const APP_B = 'cli_bbbbbbbbbbbbbbbb'

async function callCli<T>(method: string, params: unknown, ctx: RpcContext): Promise<T> {
  const def = LARK_CLI_RPC_METHODS.find((m) => m.name === method)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test helper calls registered RPC method.
  return (await def.handler(params as never, ctx)) as T
}

afterEach(() => {
  vi.clearAllMocks()
  sessionBotMap.clear()
  delete process.env.ORCA_TEST_LARK_CONNECTOR
})

describe('Item B: exact container scoping & frozen worker dispatch scope (#4)', () => {
  it('isolates dual threads in the same group (omt_A cannot read parent oc_group_A or sibling omt_B)', async () => {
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
      larkApps: [{ appId: APP_A, region: 'feishu' }]
    }
    sessionBotMap.set(BOT_HOME_SESSION, bot.id)
    readBotTurnMock.mockResolvedValue({
      turn: {
        askers: [{ kind: 'person', source: 'lark', userId: 'ou_alice', role: 'member' }],
        typedByOwner: false,
        automationRun: false,
        readBack: false,
        wokenAt: {
          source: 'lark',
          placeId: 'oc_group_A',
          messageRef: `lark:${APP_A}:oc_group_A:om_wake_A`
        }
      },
      conversation: { source: 'lark', externalId: `${APP_A}:omt_A` }
    })

    const client = {
      listChats: vi.fn(async () => ({ items: [{ chatId: 'oc_group_A', name: 'Group A' }] })),
      getChatInfo: vi.fn(async () => ({ chatId: 'oc_group_A', name: 'Group A' })),
      listMessages: vi.fn(async ({ containerId }: { containerId: string }) => ({
        items: [{ messageId: `om_${containerId}`, msgType: 'text', bodyContent: '{"text":"ok"}' }],
        hasMore: false
      }))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host stub implements only methods exercised by cliChats/cliRead.
    const host = {
      listAppStates: vi.fn(async () => [
        {
          appId: APP_A,
          region: 'feishu',
          botId: bot.id,
          ownerOpenId: 'ou_owner',
          wsState: 'connected',
          wsHistory: [],
          apiErrors: []
        }
      ]),
      getRestClient: vi.fn(() => client),
      stateStore: {
        findThread: () => null,
        listThreadsForApp: () => [],
        getMessage: () => null,
        hasAuthorizedDmMember: () => false
      }
    } as unknown as LarkHostService

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test RpcContext stub.
    const ctx = {
      runtime: {
        bots: { assertEnabled: () => {}, enabled: () => true, list: () => [bot] },
        larkHost: host,
        ensureLarkHost: async () => host,
        getOrchestrationDb: () => null,
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
      },
      orchestrationCaller: {
        sessionId: BOT_HOME_SESSION,
        orcaSessionId: BOT_HOME_SESSION,
        address: `orca_session_id:${BOT_HOME_SESSION}`,
        terminalHandle: null,
        paneKey: 'pane-bot',
        workspaceId: 'folder-1'
      }
    } as unknown as RpcContext

    const chats = await callCli<{
      ok: boolean
      value?: { chats: unknown[]; threads: { threadId: string }[] }
    }>('bots.lark.cliChats', { callerSessionId: BOT_HOME_SESSION }, ctx)
    expect(chats.ok).toBe(true)
    expect(chats.value?.chats).toEqual([])
    expect(chats.value?.threads.map((t) => t.threadId)).toEqual(['omt_A'])

    // Parent group chat and sibling thread omt_B in the same group are BOTH refused!
    for (const target of ['oc_group_A', 'omt_B']) {
      const denied = await callCli<{ ok: boolean; error?: string }>(
        'bots.lark.cliRead',
        { callerSessionId: BOT_HOME_SESSION, target },
        ctx
      )
      expect(denied.ok).toBe(false)
      expect(denied.error).toMatch(/outside the active waking/i)
    }

    // Waking thread omt_A is permitted.
    const allowed = await callCli<{ ok: boolean; value?: { containerId: string } }>(
      'bots.lark.cliRead',
      { callerSessionId: BOT_HOME_SESSION, target: 'omt_A' },
      ctx
    )
    expect(allowed.ok).toBe(true)
    expect(allowed.value?.containerId).toBe('omt_A')
  })

  it('freezes DM A worker scope at dispatch creation so Home switching to DM B or App B never escalates the worker', async () => {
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
        { appId: APP_A, region: 'feishu' },
        { appId: APP_B, region: 'feishu' }
      ]
    }
    sessionBotMap.set(BOT_HOME_SESSION, bot.id)

    // 1. At worker dispatch creation time, Home Chat is serving non-owner DM A on APP_A.
    readBotTurnMock.mockResolvedValueOnce({
      turn: {
        askers: [
          {
            kind: 'person',
            source: 'lark',
            userId: 'ou_alice',
            workspaceId: APP_A,
            role: 'member'
          }
        ],
        typedByOwner: false,
        automationRun: false,
        readBack: false,
        wokenAt: {
          source: 'lark',
          placeId: 'oc_dm_A',
          messageRef: `lark:${APP_A}:oc_dm_A:om_dm_a_1`
        }
      },
      conversation: { source: 'lark', externalId: `${APP_A}:oc_dm_A` }
    })

    let stampedActsForJson: string | null = null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test db stub implements only dispatch lookup/update methods.
    const db = {
      db: {
        prepare: () => ({
          run: (json: string) => {
            stampedActsForJson = json
          }
        })
      },
      getActiveDispatchForIdentity: vi.fn(() => ({
        id: 'ctx_dm_a_worker',
        task_id: 'task_dm_a',
        acts_for: stampedActsForJson,
        launch_token_hash: null,
        creator_orca_session_id: BOT_HOME_SESSION,
        creator_dispatch_id: null,
        creator_handle: `orca_session_id:${BOT_HOME_SESSION}`
      })),
      getTask: vi.fn(() => ({
        id: 'task_dm_a',
        created_by_terminal_handle: `orca_session_id:${BOT_HOME_SESSION}`,
        created_by_pane_key: null
      })),
      getActiveDispatchForCreator: vi.fn(() => null)
    } as unknown as OrchestrationDb

    const clientA = {
      listChats: vi.fn(async () => ({ items: [] })),
      getChatInfo: vi.fn(async (chatId: string) => ({ chatId, name: `Chat ${chatId}` })),
      listMessages: vi.fn(async ({ containerId }: { containerId: string }) => ({
        items: [{ messageId: `om_${containerId}`, msgType: 'text', bodyContent: '{"text":"dmA"}' }],
        hasMore: false
      }))
    }
    const clientB = {
      listChats: vi.fn(async () => ({ items: [] })),
      getChatInfo: vi.fn(async (chatId: string) => ({ chatId, name: `AppB ${chatId}` })),
      listMessages: vi.fn(async () => ({ items: [], hasMore: false }))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host stub implements only methods exercised by worker scope tests.
    const host = {
      listAppStates: vi.fn(async () => [
        {
          appId: APP_A,
          region: 'feishu',
          botId: bot.id,
          ownerOpenId: 'ou_owner_A',
          wsState: 'connected',
          wsHistory: [],
          apiErrors: []
        },
        {
          appId: APP_B,
          region: 'feishu',
          botId: bot.id,
          ownerOpenId: 'ou_owner_B',
          wsState: 'connected',
          wsHistory: [],
          apiErrors: []
        }
      ]),
      getRestClient: vi.fn((appId: string) => (appId === APP_A ? clientA : clientB)),
      stateStore: {
        findThread: () => null,
        listThreadsForApp: () => [],
        getMessage: () => null,
        hasAuthorizedDmMember: () => false
      }
    } as unknown as LarkHostService

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime stub.
    const runtime = {
      bots: { assertEnabled: () => {}, enabled: () => true, list: () => [bot] },
      larkHost: host,
      ensureLarkHost: async () => host,
      getOrchestrationDb: () => db,
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
    } as unknown as OrcaRuntimeService

    await freezeLarkWorkerDispatchScope(
      runtime,
      db,
      'ctx_dm_a_worker',
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid UUID literal for branded OrcaSessionId in test.
        sessionId: BOT_HOME_SESSION as OrcaSessionId,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid UUID literal for branded OrcaSessionId in test.
        orcaSessionId: BOT_HOME_SESSION as OrcaSessionId,
        address: `orca_session_id:${BOT_HOME_SESSION}`,
        terminalHandle: null,
        paneKey: 'pane-bot',
        workspaceId: 'folder-1'
      },
      undefined
    )
    expect(stampedActsForJson).not.toBeNull()

    // 2. Now Home Chat switches live to DM B (or even to an owner turn on APP_B)!
    readBotTurnMock.mockResolvedValue({
      turn: {
        askers: [{ kind: 'person', source: 'lark', userId: 'ou_owner_B', role: 'owner' }],
        typedByOwner: true,
        automationRun: false,
        readBack: false,
        wokenAt: {
          source: 'lark',
          placeId: 'oc_dm_B',
          messageRef: `lark:${APP_B}:oc_dm_B:om_dm_b_1`
        }
      },
      conversation: { source: 'lark', externalId: `${APP_B}:oc_dm_B` }
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test RpcContext stub.
    const workerCtx = {
      runtime,
      orchestrationCaller: {
        sessionId: WORKER_SESSION,
        orcaSessionId: WORKER_SESSION,
        address: `orca_session_id:${WORKER_SESSION}`,
        terminalHandle: null,
        paneKey: 'pane-worker',
        workspaceId: 'folder-1'
      }
    } as unknown as RpcContext

    // Worker CANNOT read DM B on App A or App B, and CANNOT access App B at all!
    const readDmB = await callCli<{ ok: boolean; error?: string }>(
      'bots.lark.cliRead',
      { callerSessionId: WORKER_SESSION, appId: APP_A, target: 'oc_dm_B' },
      workerCtx
    )
    expect(readDmB.ok).toBe(false)
    expect(readDmB.error).toMatch(/outside the active waking/i)

    const readAppB = await callCli<{ ok: boolean; error?: string }>(
      'bots.lark.cliRead',
      { callerSessionId: WORKER_SESSION, appId: APP_B, target: 'oc_dm_B' },
      workerCtx
    )
    expect(readAppB.ok).toBe(false)
    expect(readAppB.error).toMatch(/outside the active waking|bound to/i)
    expect(clientB.listMessages).not.toHaveBeenCalled()

    // Worker CAN still read its own frozen DM A on App A, and readBotTurn was NOT called again for the worker!
    const readDmA = await callCli<{ ok: boolean; value?: { containerId: string; appId: string } }>(
      'bots.lark.cliRead',
      { callerSessionId: WORKER_SESSION, appId: APP_A, target: 'oc_dm_A' },
      workerCtx
    )
    expect(readDmA.ok).toBe(true)
    expect(readDmA.value?.appId).toBe(APP_A)
    expect(readDmA.value?.containerId).toBe('oc_dm_A')
    // readBotTurn was called only once (at freeze time), NEVER when serving the worker's later RPC.
    expect(readBotTurnMock).toHaveBeenCalledTimes(1)
  })

  it('fails closed to none when non-owner worker acts_for is missing, corrupt, or conflicting', () => {
    expect(deriveFrozenWorkerLarkScope(null).readScope).toEqual({ kind: 'none' })
    expect(deriveFrozenWorkerLarkScope(parseStampedAskers('not-json')).readScope).toEqual({
      kind: 'none'
    })
    expect(
      deriveFrozenWorkerLarkScope([
        {
          kind: 'person',
          source: 'lark',
          userId: 'ou_1',
          workspaceId: APP_A,
          role: 'member',
          messageRef: `lark:${APP_A}:oc_1:om_1`
        },
        {
          kind: 'person',
          source: 'lark',
          userId: 'ou_2',
          workspaceId: APP_B,
          role: 'member',
          messageRef: `lark:${APP_B}:oc_2:om_2`
        }
      ]).readScope
    ).toEqual({ kind: 'none' })
  })
})
