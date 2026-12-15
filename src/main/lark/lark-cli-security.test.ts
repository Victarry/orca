// Security regression tests for P1 #1, #2, #3, #4, #13 across Lark CLI RPCs and connector.reply.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationRequestEvidence } from '../../cli/orchestration/identity/orchestration-compatibility-envelope'
import { LARK_CLI_RPC_METHOD_NAMES } from '../../shared/rpc-contract/bots-lark-cli-params'
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import * as botSessionTabs from '../bots/bot-session-tabs'
import * as botRecipient from '../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import { needsOrchestrationCallerResolution } from '../runtime/rpc/orchestration/callers/orchestration-session-caller'
import { CONNECTOR_METHODS } from '../runtime/rpc/methods/connectors/connector'
import type { RpcContext } from '../runtime/rpc/core'
import { LARK_CLI_RPC_METHODS } from './lark-cli-rpc'
import { clearLarkPartialDeliveriesForTests } from './lark-proactive-delivery'
import { clearLarkReplyDedupeForTests, clearLarkReplyTicketsForTests } from './lark-bot-reply'
import { clearStagedLarkOutboundUploadsForTests } from './lark-outbound-upload-store'
import type { LarkAppRuntimeState, LarkHostService } from './lark-host-service'
import type { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_aabbccddeeff0011'
const BOT_SESSION = '55555555-5555-4555-8555-555555555555'
const WORKER_SESSION = '66666666-6666-4666-8666-666666666666'
const STRANGER_SESSION = '77777777-7777-4777-8777-777777777777'

const BOT: Bot = {
  id: 'bot-ops',
  name: 'OpsBot',
  hostId: 'local',
  folder: 'ops',
  folderWorkspaceId: 'fw-ops',
  agent: 'codex',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [{ source: 'lark', id: 'ou_member_a', workspaceId: APP_ID, name: 'Alice' }],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  larkApps: [{ appId: APP_ID, region: 'feishu' as const }],
  createdAt: 1,
  updatedAt: 1
}

function callLarkCli<T>(name: string, params: unknown, ctx: RpcContext): Promise<T> {
  const method = LARK_CLI_RPC_METHODS.find((m) => m.name === name)
  if (!method) {
    throw new Error(`Missing Lark CLI RPC ${name}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic RPC dispatch by name in unit test.
  return (method.handler as (p: unknown, c: RpcContext) => Promise<T>)(params, ctx)
}

function makeFakeRestClient() {
  return {
    sendMessage: vi.fn(async () => ({ messageId: 'om_sent_1' })),
    replyMessage: vi.fn(async () => ({ messageId: 'om_reply_1' })),
    uploadImage: vi.fn(async () => ({ imageKey: 'img_1' })),
    uploadFile: vi.fn(async () => ({ fileKey: 'file_1' })),
    addReaction: vi.fn(async () => ({ reactionId: 'react_1' })),
    getMessage: vi.fn(async (messageId: string) => ({
      messageId,
      chatId: messageId === 'om_unauth' ? 'oc_unauth_group' : 'oc_group_A',
      msgType: 'text'
    })),
    getChatInfo: vi.fn(async (chatId: string) => ({
      chatId,
      chatMode: 'group',
      name: chatId === 'oc_group_A' ? 'Group A' : 'Private Group B'
    })),
    listChatMembers: vi.fn(async () => ({ items: [], hasMore: false })),
    listChats: vi.fn(async () => ({
      items: [
        { chatId: 'oc_group_A', name: 'Group A' },
        { chatId: 'oc_private_B', name: 'Private Group B' }
      ],
      hasMore: false
    })),
    listMessages: vi.fn(async () => ({
      hasMore: true,
      items: [
        {
          messageId: 'om_3',
          msgType: 'text',
          createTime: '3000',
          bodyContent: '{"text":"newest"}'
        },
        {
          messageId: 'om_2',
          msgType: 'text',
          createTime: '2000',
          bodyContent: '{"text":"middle"}'
        },
        { messageId: 'om_1', msgType: 'text', createTime: '1000', bodyContent: '{"text":"oldest"}' }
      ]
    }))
  }
}

function makeTestEnv(
  options: {
    verifiedSessionId?: string
    pairedDeviceId?: string
    activeDispatches?: Record<
      string,
      {
        id: string
        creator_orca_session_id: string | null
        creator_dispatch_id: string | null
        creator_handle: string | null
        acts_for: string | null
      }
    >
    unpairedCode?: string
  } = {}
) {
  const client = makeFakeRestClient()
  const stateStore = new LarkStateStore(':memory:')
  stateStore.upsertThread({
    appId: APP_ID,
    threadId: 'omt_A',
    rootMessageId: 'om_root_A',
    chatId: 'oc_group_A',
    botId: BOT.id
  })
  stateStore.upsertThread({
    appId: APP_ID,
    threadId: 'omt_B',
    rootMessageId: 'om_root_B',
    chatId: 'oc_private_B',
    botId: BOT.id
  })
  const appState: LarkAppRuntimeState = {
    appId: APP_ID,
    region: 'feishu',
    botId: BOT.id,
    ownerOpenId: options.unpairedCode ? undefined : 'ou_owner',
    ownerName: options.unpairedCode ? undefined : 'Owner',
    autoReplyChatIds: [],
    wsState: 'connected',
    wsHistory: [{ at: 1_700_000_000_000, state: 'connected' }],
    apiErrors: [],
    ...(options.unpairedCode ? { pairingCode: options.unpairedCode } : {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub REST client implements the subset called by CLI RPC handlers.
  const restClient = client as unknown as LarkRestClient
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal LarkHostService stub.
  const host = {
    stateStore,
    listAppStates: vi.fn(async () => [appState]),
    getRestClient: vi.fn(() => restClient),
    credentialStore: { getApp: vi.fn(async () => null) }
  } as unknown as LarkHostService

  const dispatches = options.activeDispatches ?? {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext for Lark CLI security tests.
  const ctx = {
    pairedDeviceId: options.pairedDeviceId,
    ...(options.verifiedSessionId
      ? {
          orchestrationCaller: {
            address: `orca_session_id:${options.verifiedSessionId}`,
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: options.verifiedSessionId,
            sessionId: options.verifiedSessionId,
            workspaceId: folderWorkspaceKey(BOT.folderWorkspaceId)
          }
        }
      : {}),
    runtime: {
      larkHost: host,
      ensureLarkHost: vi.fn(async () => host),
      bots: {
        enabled: () => true,
        assertEnabled: () => {},
        list: () => [BOT]
      },
      lookAround: {
        botOfLook: () => null,
        botOfTidyUp: () => null
      },
      getOrchestrationDb: () => ({
        getActiveDispatchForIdentity: (address: string) => dispatches[address],
        getDispatchContextById: (id: string) =>
          Object.values(dispatches).find((entry) => entry.id === id)
      }),
      getExternalConversationSeam: () => ({
        replyTarget: () => ({
          key: { source: 'lark', externalId: `${APP_ID}:oc_group_A` },
          turnId: 1,
          worktreeId: folderWorkspaceKey(BOT.folderWorkspaceId),
          bot: { kind: 'bot', botId: BOT.id },
          place: 'Group A'
        })
      })
    }
  } as unknown as RpcContext

  return { ctx, client, host }
}

afterEach(() => {
  clearLarkPartialDeliveriesForTests()
  clearLarkReplyDedupeForTests()
  clearLarkReplyTicketsForTests()
  clearStagedLarkOutboundUploadsForTests()
  vi.restoreAllMocks()
  delete process.env.ORCA_TEST_LARK_CONNECTOR
})

describe('Lark CLI security & scoping (P1 #1, #2, #3, #4, #13)', () => {
  it('wires all bots.lark.cli* methods into session evidence transport and host admission (P1 #1)', () => {
    const evidence = new OrchestrationRequestEvidence({
      ORCA_AGENT_SESSION_ID: BOT_SESSION
    })
    for (const method of LARK_CLI_RPC_METHOD_NAMES) {
      const envelope = evidence.envelopeFor(method, {
        remote: false,
        mutation: true,
        requestId: 'req-1'
      })
      expect(envelope.orchestrationCompatibilityEvidence?.agentSessionId, method).toBe(BOT_SESSION)

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission checks method and evidence only.
      const req = {
        id: 'r1',
        method,
        params: {},
        orchestrationCompatibilityEvidence: { agentSessionId: BOT_SESSION }
      } as unknown as Parameters<typeof needsOrchestrationCallerResolution>[0]
      expect(needsOrchestrationCallerResolution(req, undefined), method).toBe(true)
    }
  })

  it('rejects forged/missing/mismatched/unlinked agent sessions and inherits worker creator-chain guards while allowing human owner CLI (P1 #1)', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    vi.spyOn(botSessionTabs, 'botOfSession').mockImplementation((_bots, id) =>
      id === BOT_SESSION ? BOT : null
    )

    // 1. Forged callerSessionId without verified orchestrationCaller -> fail-closed rejected.
    const forgedEnv = makeTestEnv()
    const forgedRes = await callLarkCli<{ ok: boolean; error?: string }>(
      'bots.lark.cliSend',
      { callerSessionId: BOT_SESSION, target: 'owner', text: 'spoof' },
      forgedEnv.ctx
    )
    expect(forgedRes.ok).toBe(false)
    expect(forgedRes.error).toMatch(/missing or invalid/i)
    expect(forgedEnv.client.sendMessage).not.toHaveBeenCalled()

    // 2. Mismatched callerSessionId vs verified session -> fail-closed rejected.
    const mismatchEnv = makeTestEnv({ verifiedSessionId: STRANGER_SESSION })
    const mismatchRes = await callLarkCli<{ ok: boolean; error?: string }>(
      'bots.lark.cliSend',
      { callerSessionId: BOT_SESSION, target: 'owner', text: 'spoof' },
      mismatchEnv.ctx
    )
    expect(mismatchRes.ok).toBe(false)
    expect(mismatchRes.error).toMatch(/mismatch/i)

    // 3. Unlinked non-bot agent session (no bot, no bot worker dispatch) -> fail-closed rejected (never falls back to unique bot!).
    const unlinkedEnv = makeTestEnv({ verifiedSessionId: STRANGER_SESSION })
    const unlinkedRes = await callLarkCli<{ ok: boolean; error?: string }>(
      'bots.lark.cliSend',
      { target: 'owner', text: 'bypass attempt' },
      unlinkedEnv.ctx
    )
    expect(unlinkedRes.ok).toBe(false)
    expect(unlinkedRes.error).toMatch(/not linked to a bot/i)
    expect(unlinkedEnv.client.sendMessage).not.toHaveBeenCalled()

    // 4. Worker spawned during a non-owner turn inherits creator-chain non-owner guard -> cliSend refused!
    vi.spyOn(botRecipient, 'readBotTurn').mockResolvedValue({
      turn: {
        rootItemId: 'r1',
        askers: [{ kind: 'owner' }],
        askedBy: [{ kind: 'owner' }],
        request: null,
        actingOnRequestId: null,
        requestIds: [],
        wokenAt: null
      },
      conversation: null,
      actsFor: [{ kind: 'owner' }],
      triggeredBy: null
    })
    const nonOwnerWorkerEnv = makeTestEnv({
      verifiedSessionId: WORKER_SESSION,
      activeDispatches: {
        [`orca_session_id:${WORKER_SESSION}`]: {
          id: 'ctx_w1',
          creator_orca_session_id: BOT_SESSION,
          creator_dispatch_id: null,
          creator_handle: null,
          acts_for: JSON.stringify([
            {
              kind: 'person',
              source: 'lark',
              userId: 'ou_member_a',
              workspaceId: APP_ID,
              role: 'member'
            }
          ])
        }
      }
    })
    const workerSendRes = await callLarkCli<{ ok: boolean; error?: string }>(
      'bots.lark.cliSend',
      { callerSessionId: WORKER_SESSION, target: 'owner', text: 'exfil' },
      nonOwnerWorkerEnv.ctx
    )
    expect(workerSendRes.ok).toBe(false)
    expect(workerSendRes.error).toMatch(/external or non-owner/i)
    expect(nonOwnerWorkerEnv.client.sendMessage).not.toHaveBeenCalled()

    // 5. Worker spawned during an owner turn succeeds within bot whitelist.
    const ownerWorkerEnv = makeTestEnv({
      verifiedSessionId: WORKER_SESSION,
      activeDispatches: {
        [`orca_session_id:${WORKER_SESSION}`]: {
          id: 'ctx_w2',
          creator_orca_session_id: BOT_SESSION,
          creator_dispatch_id: null,
          creator_handle: null,
          acts_for: JSON.stringify([{ kind: 'owner' }])
        }
      }
    })
    const ownerWorkerRes = await callLarkCli<{ ok: boolean }>(
      'bots.lark.cliSend',
      { callerSessionId: WORKER_SESSION, target: 'owner', text: 'worker report' },
      ownerWorkerEnv.ctx
    )
    expect(ownerWorkerRes.ok).toBe(true)

    // 6. Pure human owner terminal CLI (no agent session, no worker dispatch) works locally and paired.
    const humanLocalEnv = makeTestEnv()
    expect(
      await callLarkCli<{ ok: boolean }>(
        'bots.lark.cliSend',
        { target: 'owner', text: 'manual send' },
        humanLocalEnv.ctx
      )
    ).toMatchObject({ ok: true })

    const humanPairedEnv = makeTestEnv({ pairedDeviceId: 'dev-mac-1' })
    expect(
      await callLarkCli<{ ok: boolean }>(
        'bots.lark.cliSend',
        { target: 'owner', text: 'paired manual send' },
        humanPairedEnv.ctx
      )
    ).toMatchObject({ ok: true })
  })

  it('rejects cross-session spoofing on connector.reply, connector.react, and bots.lark.cliReply (P1 #1)', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const replyMethod = CONNECTOR_METHODS.find((m) => m.name === 'connector.reply')!
    const reactMethod = CONNECTOR_METHODS.find((m) => m.name === 'connector.react')!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic handler invocation in test.
    const replyHandler = replyMethod.handler as (p: unknown, c: RpcContext) => Promise<unknown>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic handler invocation in test.
    const reactHandler = reactMethod.handler as (p: unknown, c: RpcContext) => Promise<unknown>

    const spoofEnv = makeTestEnv({ verifiedSessionId: STRANGER_SESSION })
    await expect(
      replyHandler({ sessionId: BOT_SESSION, replyId: 'r1', text: 'hijack' }, spoofEnv.ctx)
    ).rejects.toThrow(/unverified or different session/i)

    vi.spyOn(botRecipient, 'readBotTurn').mockResolvedValueOnce({
      turn: {
        rootItemId: 'r1',
        askers: [{ kind: 'owner' }],
        askedBy: [{ kind: 'owner' }],
        request: null,
        actingOnRequestId: null,
        requestIds: [],
        wokenAt: {
          source: 'lark',
          placeId: 'oc_group_A',
          messageRef: `lark:${APP_ID}:oc_group_A:om_wake_A`
        }
      },
      conversation: { source: 'lark', externalId: `${APP_ID}:oc_group_A` },
      actsFor: [{ kind: 'owner' }],
      triggeredBy: null
    })
    await expect(
      reactHandler({ sessionId: BOT_SESSION, emoji: ':thumbsup:' }, spoofEnv.ctx)
    ).rejects.toThrow(/unverified or different session/i)
    expect(spoofEnv.client.addReaction).not.toHaveBeenCalled()

    const cliReplySpoof = await callLarkCli<{ ok: boolean; error?: string }>(
      'bots.lark.cliReply',
      { callerSessionId: BOT_SESSION, replyTicket: 't1', replyId: 'r1', text: 'hijack' },
      spoofEnv.ctx
    )
    expect(cliReplySpoof.ok).toBe(false)
    expect(cliReplySpoof.error).toMatch(/missing or does not match/i)
  })

  it('rejects cliReact on an unauthorized group message for bot sessions (P1 #2)', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    vi.spyOn(botSessionTabs, 'botOfSession').mockReturnValue(BOT)
    vi.spyOn(botRecipient, 'readBotTurn').mockResolvedValue({
      turn: {
        rootItemId: 'r1',
        askers: [{ kind: 'owner' }],
        askedBy: [{ kind: 'owner' }],
        request: null,
        actingOnRequestId: null,
        requestIds: [],
        wokenAt: null
      },
      conversation: null,
      actsFor: [{ kind: 'owner' }],
      triggeredBy: null
    })
    const env = makeTestEnv({ verifiedSessionId: BOT_SESSION })
    const res = await callLarkCli<{ ok: boolean; error?: string }>(
      'bots.lark.cliReact',
      { callerSessionId: BOT_SESSION, messageId: 'om_unauth', emoji: ':thumbsup:' },
      env.ctx
    )
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/unauthorized chat/i)
    expect(env.client.addReaction).not.toHaveBeenCalled()
  })

  it('strips pairingCode from bots.lark.cliStatus JSON even while pending pairing (P1 #3)', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const env = makeTestEnv({ unpairedCode: '842913' })
    const res = await callLarkCli<{
      ok: boolean
      value?: { apps: { appId: string; pendingPairing: boolean; connectedAt?: number }[] }
    }>('bots.lark.cliStatus', {}, env.ctx)
    expect(res.ok).toBe(true)
    expect(res.value?.apps[0]).toMatchObject({
      appId: APP_ID,
      pendingPairing: true,
      connectedAt: 1_700_000_000_000
    })
    const json = JSON.stringify(res)
    expect(json).not.toContain('pairingCode')
    expect(json).not.toContain('842913')
  })

  it('scopes non-owner cliChats and cliRead strictly to the waking group A and reads newest messages in chronological order (P1 #4, #13)', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    vi.spyOn(botSessionTabs, 'botOfSession').mockReturnValue(BOT)
    vi.spyOn(botRecipient, 'readBotTurn').mockResolvedValue({
      turn: {
        rootItemId: 'r1',
        askers: [
          {
            kind: 'person',
            source: 'lark',
            userId: 'ou_member_a',
            workspaceId: APP_ID,
            role: 'member'
          }
        ],
        askedBy: [],
        request: 'check history',
        actingOnRequestId: null,
        requestIds: [],
        wokenAt: {
          source: 'lark',
          placeId: 'oc_group_A',
          messageRef: `lark:${APP_ID}:oc_group_A:om_wake_A`
        }
      },
      conversation: { source: 'lark', externalId: `${APP_ID}:omt_A` },
      actsFor: [
        {
          kind: 'person',
          source: 'lark',
          userId: 'ou_member_a',
          workspaceId: APP_ID,
          role: 'member'
        }
      ],
      triggeredBy: null
    })

    const nonOwnerEnv = makeTestEnv({ verifiedSessionId: BOT_SESSION })

    // Non-owner cliChats on thread waking turn: sees ONLY waking thread omt_A, NEVER parent chat, private group B, or owner.
    const chatsRes = await callLarkCli<{
      ok: boolean
      value?: { owners: unknown[]; chats: { chatId: string }[]; threads: { threadId: string }[] }
    }>('bots.lark.cliChats', { callerSessionId: BOT_SESSION }, nonOwnerEnv.ctx)
    expect(chatsRes.ok).toBe(true)
    expect(chatsRes.value?.owners).toEqual([])
    expect(chatsRes.value?.chats).toEqual([])
    expect(chatsRes.value?.threads.map((t) => t.threadId)).toEqual(['omt_A'])
    expect(nonOwnerEnv.client.listChats).not.toHaveBeenCalled()

    // Non-owner cliRead on private group B, parent group A, or sibling thread omt_B -> strictly refused!
    for (const deniedTarget of ['oc_private_B', 'oc_group_A', 'omt_B']) {
      const crossRead = await callLarkCli<{ ok: boolean; error?: string }>(
        'bots.lark.cliRead',
        { callerSessionId: BOT_SESSION, target: deniedTarget },
        nonOwnerEnv.ctx
      )
      expect(crossRead.ok).toBe(false)
      expect(crossRead.error).toMatch(/outside the active waking/i)
    }

    // Non-owner cliRead on waking thread omt_A -> succeeds, sends ByCreateTimeDesc, and returns chronological order.
    const allowedRead = await callLarkCli<{
      ok: boolean
      value?: { messages: { messageId: string; text: string }[] }
    }>(
      'bots.lark.cliRead',
      { callerSessionId: BOT_SESSION, target: 'omt_A', limit: 10 },
      nonOwnerEnv.ctx
    )
    expect(allowedRead.ok).toBe(true)
    expect(nonOwnerEnv.client.listMessages).toHaveBeenCalledWith(
      expect.objectContaining({
        containerId: 'omt_A',
        containerIdType: 'thread',
        pageSize: 10,
        sortType: 'ByCreateTimeDesc'
      })
    )
    expect(allowedRead.value?.messages.map((m) => m.messageId)).toEqual(['om_1', 'om_2', 'om_3'])
    expect(allowedRead.value?.messages.map((m) => m.text)).toEqual(['oldest', 'middle', 'newest'])

    // Pure human owner CLI still sees private group B and can read it.
    const ownerEnv = makeTestEnv()
    const ownerChats = await callLarkCli<{
      ok: boolean
      value?: { owners: unknown[]; chats: { chatId: string }[] }
    }>('bots.lark.cliChats', {}, ownerEnv.ctx)
    expect(ownerChats.ok).toBe(true)
    expect(ownerChats.value?.owners).toHaveLength(1)
    expect(ownerChats.value?.chats.map((c) => c.chatId)).toEqual(['oc_group_A', 'oc_private_B'])
    const ownerReadB = await callLarkCli<{ ok: boolean }>(
      'bots.lark.cliRead',
      { target: 'oc_private_B' },
      ownerEnv.ctx
    )
    expect(ownerReadB.ok).toBe(true)
  })
})
