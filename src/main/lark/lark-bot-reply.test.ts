import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { HandlerContext } from '../../cli/dispatch/dispatch'
import { RuntimeClientError } from '../../cli/runtime/connection/types'
import { BOT_REPLY_HANDLERS } from '../../cli/bots/bot-reply'
import type { ReplyTarget } from '../external-conversations/external-conversation-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { actAsBot, ConnectorActError } from '../runtime/rpc/methods/connector-act'
import type { RpcContext } from '../runtime/rpc/core'
import {
  clearLarkReplyDedupeForTests,
  clearLarkReplyTicketsForTests,
  LARK_LOCAL_REPLY_REQUIRED,
  reactToLarkTurn,
  replyToLarkTurn,
  resolveActiveLarkReplyContext,
  resolveFrozenLarkReplyContext,
  throwIfLocalLarkReplyRequired
} from './lark-bot-reply'
import type { LarkAppRuntimeState, LarkHostService } from './lark-host-service'
import type { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_aabbccddeeff0011'
const SESSION_ID = '55555555-5555-4555-8555-555555555555'
const OTHER_SESSION_ID = '66666666-6666-4666-8666-666666666666'
const BOT = {
  id: 'bot-1',
  name: 'DevBot',
  folderWorkspaceId: 'fw-bot-1',
  members: []
}
const WORKTREE_ID = folderWorkspaceKey(BOT.folderWorkspaceId)

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-lark-bot-reply-'))
  tempDirs.push(dir)
  return dir
}

function makeCallerContext(runtime: OrcaRuntimeService, verifiedSessionId?: string): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext for unit tests.
  return {
    runtime,
    ...(verifiedSessionId
      ? {
          orchestrationCaller: {
            address: `orca_session_id:${verifiedSessionId}`,
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: verifiedSessionId,
            sessionId: verifiedSessionId,
            workspaceId: WORKTREE_ID
          }
        }
      : {})
  } as unknown as RpcContext
}

function makeFakeClient() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test LarkRestClient stub implements only the methods exercised by reply/react.
  return {
    sendMessage: vi.fn(async () => ({ messageId: 'om_out_1' })),
    replyMessage: vi.fn(async () => ({ messageId: 'om_reply_1' })),
    uploadImage: vi.fn(async () => ({ imageKey: 'img_v3_1' })),
    uploadFile: vi.fn(async () => ({ fileKey: 'file_v3_1' })),
    addReaction: vi.fn(async () => ({ reactionId: 'react_1' })),
    listChats: vi.fn(async () => ({ items: [], hasMore: false }))
  } as unknown as LarkRestClient & {
    sendMessage: ReturnType<typeof vi.fn>
    replyMessage: ReturnType<typeof vi.fn>
    uploadImage: ReturnType<typeof vi.fn>
    uploadFile: ReturnType<typeof vi.fn>
    addReaction: ReturnType<typeof vi.fn>
  }
}

function makeRuntime(client: LarkRestClient, stateStore = new LarkStateStore(':memory:')) {
  const apps: LarkAppRuntimeState[] = [
    {
      appId: APP_ID,
      region: 'feishu',
      botId: BOT.id,
      ownerOpenId: 'ou_owner',
      autoReplyChatIds: [],
      wsState: 'connected',
      wsHistory: [],
      apiErrors: []
    }
  ]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test LarkHostService stub implements only the methods exercised by lark-bot-reply.
  const larkHost = {
    stateStore,
    listAppStates: vi.fn(async (botId?: string) =>
      botId ? apps.filter((entry) => entry.botId === botId) : apps
    ),
    getRestClient: vi.fn((id: string) => (id === APP_ID ? client : null)),
    credentialStore: { getApp: vi.fn(async () => null) }
  } as unknown as LarkHostService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime stub exposes only the seams read by lark-bot-reply.
  return {
    bots: { enabled: () => true, list: () => [BOT] },
    larkHost,
    ensureLarkHost: vi.fn(async () => larkHost),
    lookAround: {
      botOfLook: () => null,
      botOfTidyUp: () => null
    }
  } as unknown as OrcaRuntimeService
}

afterEach(async () => {
  clearLarkReplyDedupeForTests()
  clearLarkReplyTicketsForTests()
  vi.restoreAllMocks()
  delete process.env.ORCA_TEST_LARK_CONNECTOR
  delete process.env.ORCA_AGENT_SESSION_ID
  delete process.env.ORCA_PANE_KEY
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('lark-bot-reply', () => {
  it('allows group side-chat replies and resolves thread root message', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const stateStore = new LarkStateStore(':memory:')
    stateStore.upsertThread({
      appId: APP_ID,
      threadId: 'omt_grp_1',
      rootMessageId: 'om_root_grp',
      chatId: 'oc_grp_1',
      botId: BOT.id
    })
    const client = makeFakeClient()
    const runtime = makeRuntime(client, stateStore)
    const target: ReplyTarget = {
      key: { source: 'lark', externalId: `${APP_ID}:omt_grp_1` },
      turnId: 7,
      worktreeId: WORKTREE_ID,
      bot: { kind: 'bot', botId: BOT.id },
      place: 'Release Group'
    }

    const ctx = await resolveActiveLarkReplyContext(runtime, SESSION_ID, target)
    expect(ctx).not.toBeNull()
    expect(ctx?.destination).toMatchObject({
      kind: 'thread',
      replyToMessageId: 'om_root_grp'
    })

    const res = await replyToLarkTurn(runtime, ctx!, {
      replyId: 'rep-grp-1',
      text: 'Progress update',
      sessionId: SESSION_ID
    })
    expect(res).toMatchObject({ status: 'posted', place: 'Release Group' })
    expect(client.replyMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'om_root_grp', replyInThread: true })
    )
  })

  it('R2 P1 #2: routes orca bot reply to thread.replyMessageId (Q) when the logical root (R) is withdrawn/unavailable', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const stateStore = new LarkStateStore(':memory:')
    stateStore.upsertThread({
      appId: APP_ID,
      threadId: 'omt_withdrawn_grp',
      rootMessageId: 'om_withdrawn_root',
      replyMessageId: 'om_visible_trigger_q',
      chatId: 'oc_grp_1',
      botId: BOT.id
    })
    const client = makeFakeClient()
    client.replyMessage.mockImplementation(async (input: { messageId: string }) => {
      if (input.messageId === 'om_withdrawn_root') {
        throw new Error('withdrawn root should never be targeted')
      }
      return { messageId: 'om_reply_q_ok', threadId: 'omt_withdrawn_grp' }
    })
    const runtime = makeRuntime(client, stateStore)
    const target: ReplyTarget = {
      key: { source: 'lark', externalId: `${APP_ID}:omt_withdrawn_grp` },
      turnId: 8,
      worktreeId: WORKTREE_ID,
      bot: { kind: 'bot', botId: BOT.id },
      place: 'Release Group'
    }

    const ctx = await resolveActiveLarkReplyContext(runtime, SESSION_ID, target)
    expect(ctx?.destination).toMatchObject({
      kind: 'thread',
      receiveId: 'om_visible_trigger_q',
      replyToMessageId: 'om_visible_trigger_q'
    })

    const res = await replyToLarkTurn(runtime, ctx!, {
      replyId: 'rep-withdrawn-root-1',
      text: 'Status update in withdrawn-root topic',
      sessionId: SESSION_ID
    })
    expect(res).toMatchObject({ status: 'posted', place: 'Release Group' })
    expect(client.replyMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'om_visible_trigger_q', replyInThread: true })
    )
    expect(client.replyMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'om_withdrawn_root' })
    )
  })

  it('allows Home Chat turns woken by Lark and strictly refuses locally typed desktop Home Chat turns', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const client = makeFakeClient()
    const runtime = makeRuntime(client)
    const dmTarget: ReplyTarget = {
      key: { source: 'lark', externalId: `${APP_ID}:oc_dm_1` },
      turnId: 3,
      worktreeId: WORKTREE_ID,
      bot: { kind: 'bot-chat', botId: BOT.id },
      place: 'Feishu DM'
    }

    const larkWoken = await resolveActiveLarkReplyContext(runtime, SESSION_ID, dmTarget, {
      structuredHost: () => ({
        publishedWork: () => ({
          activeTurn: { turnId: 'turn-dm-1' },
          activeTurnOpener: {
            itemId: 'item-1',
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: 'check deploy' }],
              origin: 'connector',
              connectorConversation: { source: 'lark', externalId: `${APP_ID}:oc_dm_1` }
            }
          }
        })
      })
    })
    expect(larkWoken).not.toBeNull()
    expect(larkWoken?.destination).toMatchObject({ kind: 'chat', chatId: 'oc_dm_1' })

    const desktopLocal = await resolveActiveLarkReplyContext(runtime, SESSION_ID, dmTarget, {
      structuredHost: () => ({
        publishedWork: () => ({
          activeTurnOpener: {
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: 'internal desktop debug prompt' }]
            }
          }
        })
      })
    })
    expect(desktopLocal).toBeNull()

    const fallbackTyped = await resolveActiveLarkReplyContext(runtime, SESSION_ID, dmTarget, {
      structuredHost: () => null,
      readTurn: async () => ({
        turn: {
          rootItemId: 'r1',
          askers: [{ kind: 'owner' }],
          askedBy: [{ kind: 'owner' }],
          request: 'desktop msg',
          actingOnRequestId: null,
          requestIds: [],
          wokenAt: null,
          typedByOwner: true
        },
        conversation: { source: 'lark', externalId: `${APP_ID}:oc_dm_1` }
      })
    })
    expect(fallbackTyped).toBeNull()
  })

  it('deduplicates replies by replyId and verifies caller session on local reactions', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const client = makeFakeClient()
    const runtime = makeRuntime(client)
    const ctx = {
      botId: BOT.id,
      botName: BOT.name,
      appId: APP_ID,
      externalId: `${APP_ID}:oc_dm_1`,
      destination: {
        kind: 'chat' as const,
        receiveIdType: 'chat_id' as const,
        receiveId: 'oc_dm_1',
        chatId: 'oc_dm_1',
        label: 'Feishu DM'
      },
      place: 'Feishu DM',
      isHomeChat: true,
      activeTurnId: 'turn-1',
      openerItemId: 'item-1',
      seamTurnId: 1
    }

    const [first, second] = await Promise.all([
      replyToLarkTurn(runtime, ctx, {
        replyId: 'idem-1',
        text: 'Working on it',
        sessionId: SESSION_ID
      }),
      replyToLarkTurn(runtime, ctx, {
        replyId: 'idem-1',
        text: 'Working on it',
        sessionId: SESSION_ID
      })
    ])
    expect(first).toEqual(second)
    expect(client.sendMessage).toHaveBeenCalledTimes(1)

    const sessionTabs = await import('../bots/bot-session-tabs')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reactToLarkTurn only reads bot.id/name/members from botOfSession.
    vi.spyOn(sessionTabs, 'botOfSession').mockReturnValue(BOT as unknown as Bot)

    // Matching verified caller succeeds.
    const reacted = await reactToLarkTurn(
      runtime,
      makeCallerContext(runtime, SESSION_ID),
      SESSION_ID,
      `lark:${APP_ID}:oc_dm_1:om_msg_99`,
      ':thumbsup:'
    )
    expect(reacted).toEqual({ ok: true })
    expect(client.addReaction).toHaveBeenCalledWith('om_msg_99', 'THUMBSUP')

    // Mismatched or unverified caller is strictly rejected (P1 #1).
    await expect(
      reactToLarkTurn(
        runtime,
        makeCallerContext(runtime, OTHER_SESSION_ID),
        SESSION_ID,
        `lark:${APP_ID}:oc_dm_1:om_msg_99`,
        ':thumbsup:'
      )
    ).rejects.toMatchObject({ code: 'connector_refused' })

    await expect(
      reactToLarkTurn(
        runtime,
        makeCallerContext(runtime),
        SESSION_ID,
        `lark:${APP_ID}:oc_dm_1:om_msg_99`,
        ':thumbsup:'
      )
    ).rejects.toMatchObject({ code: 'connector_refused' })
  })

  it('freezes Home Chat turn/DM in replyTicket and rejects phase-2 delivery if Home Chat switches from DM A to DM B (P1 #9)', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const client = makeFakeClient()
    const baseRuntime = makeRuntime(client)
    const dmTarget: ReplyTarget = {
      key: { source: 'lark', externalId: `${APP_ID}:oc_dm_A` },
      turnId: 10,
      worktreeId: WORKTREE_ID,
      bot: { kind: 'bot-chat', botId: BOT.id },
      place: 'Feishu DM A'
    }
    let activeExternalId = `${APP_ID}:oc_dm_A`
    let activeTurnId = 'turn-dm-A'
    let openerItemId = 'opener-A'
    const structuredHost = () => ({
      publishedWork: () => ({
        activeTurn: { turnId: activeTurnId },
        activeTurnOpener: {
          itemId: openerItemId,
          body: {
            kind: 'message' as const,
            role: 'user' as const,
            blocks: [{ type: 'text' as const, text: 'send me the report' }],
            origin: 'connector' as const,
            connectorConversation: { source: 'lark' as const, externalId: activeExternalId }
          }
        }
      })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime adds external conversation seam.
    const runtime = Object.assign(baseRuntime, {
      getExternalConversationSeam: () => ({ replyTarget: () => dmTarget })
    }) as unknown as OrcaRuntimeService

    // Phase 1: mint frozen ticket bound to DM A / turn-dm-A.
    let ticketData: { larkReplyTicket?: string; replyId?: string } | undefined
    try {
      await throwIfLocalLarkReplyRequired(
        runtime,
        makeCallerContext(runtime, SESSION_ID),
        SESSION_ID,
        'reply',
        { upload: { name: 'report.txt', size: 12 }, postId: 'post-A-1' },
        { structuredHost }
      )
    } catch (error) {
      expect(error).toBeInstanceOf(ConnectorActError)
      if (error instanceof ConnectorActError) {
        expect(error.code).toBe(LARK_LOCAL_REPLY_REQUIRED)
        if (error.data && typeof error.data === 'object') {
          const d = error.data
          ticketData = {
            larkReplyTicket:
              'larkReplyTicket' in d && typeof d.larkReplyTicket === 'string'
                ? d.larkReplyTicket
                : undefined,
            replyId: 'replyId' in d && typeof d.replyId === 'string' ? d.replyId : undefined
          }
        }
      }
    }
    expect(ticketData?.larkReplyTicket).toBeTruthy()
    expect(ticketData?.replyId).toBe('post-A-1')

    // Between Phase 1 and Phase 2, Home Chat switches from DM A to DM B!
    activeExternalId = `${APP_ID}:oc_dm_B`
    activeTurnId = 'turn-dm-B'
    openerItemId = 'opener-B'

    // Phase 2 MUST refuse and NEVER re-address to DM B.
    expect(() =>
      resolveFrozenLarkReplyContext(
        runtime,
        {
          ticketId: ticketData!.larkReplyTicket!,
          verifiedSessionId: SESSION_ID,
          replyId: ticketData!.replyId!
        },
        { structuredHost }
      )
    ).toThrow(/changed|refusing/i)
    expect(client.sendMessage).not.toHaveBeenCalled()
  })

  it('throws lark_local_reply_required with frozen ticket from actAsBot before touching Orca Cloud', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const client = makeFakeClient()
    const baseRuntime = makeRuntime(client)
    const getConnectorCloud = vi.fn(() => {
      throw new Error('Orca Cloud must not be touched for local Lark file replies')
    })
    const sessionTabs = await import('../bots/bot-session-tabs')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: actAsBot only reads bot.id/name from botOfSession.
    vi.spyOn(sessionTabs, 'botOfSession').mockReturnValue(BOT as unknown as Bot)

    const target: ReplyTarget = {
      key: { source: 'lark', externalId: `${APP_ID}:oc_grp_1` },
      turnId: 5,
      worktreeId: WORKTREE_ID,
      bot: { kind: 'bot', botId: BOT.id },
      place: 'Feishu Group'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime stub adds external conversation seam and cloud spy.
    const runtime = Object.assign(baseRuntime, {
      getConnectorCloud,
      getExternalConversationSeam: () => ({ replyTarget: () => target })
    }) as unknown as OrcaRuntimeService

    await expect(
      actAsBot(
        {
          sessionId: SESSION_ID,
          verb: 'reply',
          args: { upload: { name: 'report.txt', size: 16 }, postId: 'p1' }
        },
        makeCallerContext(runtime, SESSION_ID)
      )
    ).rejects.toMatchObject({
      code: LARK_LOCAL_REPLY_REQUIRED,
      data: { larkReplyTicket: expect.any(String), replyId: 'p1' }
    })
    expect(getConnectorCloud).not.toHaveBeenCalled()
  })

  it('routes `orca bot reply --file` to ticket-bound local bots.lark.cliReply with file bytes and skips it on non-Lark turns', async () => {
    const dir = await makeTempDir()
    const filePath = join(dir, 'report.txt')
    await writeFile(filePath, 'hello attachment', 'utf8')
    process.env.ORCA_AGENT_SESSION_ID = SESSION_ID
    vi.spyOn(console, 'log').mockImplementation(() => {})

    // 1. Lark-woken turn: connector.act returns lark_local_reply_required with frozen ticket -> switches to bots.lark.cliReply.
    const larkCall = vi.fn(async (method: string) => {
      if (method === 'connector.act') {
        throw new RuntimeClientError(
          LARK_LOCAL_REPLY_REQUIRED,
          'Local Feishu / Lark turn requires bots.lark.cliReply.',
          { larkReplyTicket: 'ticket-frozen-1', replyId: 'reply-frozen-1', allowedFileRoots: [dir] }
        )
      }
      if (method === 'bots.lark.cliReply') {
        return {
          id: '1',
          ok: true as const,
          result: {
            ok: true,
            value: { status: 'posted', place: 'Feishu DM', messageIds: ['om_1'], posts: 1 }
          },
          _meta: { runtimeId: 'local' }
        }
      }
      throw new Error(`Unexpected RPC call: ${method}`)
    })
    await BOT_REPLY_HANDLERS['bot reply']!({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler only invokes client.call.
      client: { call: larkCall } as unknown as HandlerContext['client'],
      cwd: dir,
      json: false,
      flags: new Map<string, string | boolean>([
        ['file', 'report.txt'],
        ['text', 'See attached']
      ])
    })
    expect(larkCall.mock.calls.map(([m]) => m)).toEqual(['connector.act', 'bots.lark.cliReply'])
    expect(larkCall).toHaveBeenLastCalledWith(
      'bots.lark.cliReply',
      expect.objectContaining({
        callerSessionId: SESSION_ID,
        replyTicket: 'ticket-frozen-1',
        replyId: 'reply-frozen-1',
        text: 'See attached',
        files: [
          {
            fileName: 'report.txt',
            contentBase64: Buffer.from('hello attachment', 'utf8').toString('base64')
          }
        ]
      }),
      expect.any(Object)
    )

    // 2. Non-Lark turn: stays on connector.act and never invokes bots.lark.cliReply.
    const nonLarkCall = vi.fn(async (method: string) => {
      if (method === 'connector.act') {
        return {
          id: '2',
          ok: true as const,
          result: { ok: false, refusal: 'not_a_cloud_conversation', message: 'Not Slack' },
          _meta: { runtimeId: 'local' }
        }
      }
      throw new Error(`Unexpected RPC call: ${method}`)
    })
    await expect(
      BOT_REPLY_HANDLERS['bot reply']!({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler only invokes client.call.
        client: { call: nonLarkCall } as unknown as HandlerContext['client'],
        cwd: dir,
        json: false,
        flags: new Map<string, string | boolean>([['file', 'report.txt']])
      })
    ).rejects.toThrow(/Not Slack/)
    expect(nonLarkCall.mock.calls.map(([m]) => m)).toEqual(['connector.act'])
  })

  it('Item I: rejects larkReplyTicket redemption with 0 outbound sends when turn ended, session closed, or publishedWork snapshot released (#9)', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const dir = await makeTempDir()
    const stateStore = new LarkStateStore(join(dir, 'lark-state.json'))
    const client = makeFakeClient()
    const liveTarget: ReplyTarget = {
      key: { source: 'lark', externalId: `${APP_ID}:oc_dm_A` },
      turnId: 10,
      worktreeId: WORKTREE_ID,
      bot: { kind: 'bot-chat', botId: BOT.id },
      place: 'Feishu DM A'
    }
    const baseRuntime = makeRuntime(client, stateStore)
    let activeTarget: ReplyTarget | null = liveTarget
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime adds external conversation seam stub.
    const runtime = {
      ...baseRuntime,
      getExternalConversationSeam: () => ({
        replyTarget: () => activeTarget
      })
    } as unknown as OrcaRuntimeService

    const openerA = {
      itemId: 'item-opener-A',
      body: {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'send me a.txt' }],
        origin: 'connector' as const,
        connectorConversation: { source: 'lark' as const, externalId: `${APP_ID}:oc_dm_A` }
      }
    }

    const issueLiveTicket = async (replyId: string): Promise<string> => {
      activeTarget = liveTarget
      let issued = ''
      try {
        await throwIfLocalLarkReplyRequired(
          runtime,
          makeCallerContext(runtime, SESSION_ID),
          SESSION_ID,
          'reply',
          { postId: replyId, upload: { name: 'a.txt', size: 5 } },
          {
            structuredHost: () => ({
              publishedWork: () => ({
                activeTurn: { turnId: 'turn-10' },
                activeTurnOpener: openerA
              })
            })
          }
        )
      } catch (error) {
        expect(error).toBeInstanceOf(ConnectorActError)
        if (
          error instanceof ConnectorActError &&
          error.data &&
          typeof error.data === 'object' &&
          'larkReplyTicket' in error.data &&
          typeof error.data.larkReplyTicket === 'string'
        ) {
          issued = error.data.larkReplyTicket
        }
      }
      expect(issued.length).toBeGreaterThan(0)
      return issued
    }

    // Case 1: Turn ended (activeTurn is null, seam turnId is null, authoritative turn not live).
    const ticketEnded = await issueLiveTicket('reply-i-1')
    activeTarget = { ...liveTarget, turnId: null }
    expect(() =>
      resolveFrozenLarkReplyContext(
        runtime,
        { ticketId: ticketEnded, verifiedSessionId: SESSION_ID, replyId: 'reply-i-1' },
        {
          structuredHost: () => ({
            publishedWork: () => ({ activeTurn: null, activeTurnOpener: null })
          }),
          readAuthoritativeTurn: () => ({ isLive: false, turnId: null, openerItemId: null })
        }
      )
    ).toThrow(/ended|no longer matches/i)

    // Case 2: Session closed (publishedWork undefined, seam target null, authoritative turn null).
    const ticketClosed = await issueLiveTicket('reply-i-2')
    activeTarget = null
    expect(() =>
      resolveFrozenLarkReplyContext(
        runtime,
        { ticketId: ticketClosed, verifiedSessionId: SESSION_ID, replyId: 'reply-i-2' },
        {
          structuredHost: () => ({ publishedWork: () => undefined }),
          readAuthoritativeTurn: () => null
        }
      )
    ).toThrow(/changed or ended|refusing to deliver/i)

    // Case 3: publishedWork snapshot released (undefined) on Home Chat without authoritative opener proof.
    const ticketReleased = await issueLiveTicket('reply-i-3')
    activeTarget = liveTarget
    expect(() =>
      resolveFrozenLarkReplyContext(
        runtime,
        { ticketId: ticketReleased, verifiedSessionId: SESSION_ID, replyId: 'reply-i-3' },
        {
          structuredHost: () => ({ publishedWork: () => undefined }),
          readAuthoritativeTurn: () => null
        }
      )
    ).toThrow(/changed or ended|refusing to deliver/i)

    expect(client.sendMessage).not.toHaveBeenCalled()
    expect(client.replyMessage).not.toHaveBeenCalled()
    expect(client.uploadFile).not.toHaveBeenCalled()
  })
})
