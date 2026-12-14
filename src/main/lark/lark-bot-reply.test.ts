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
import { actAsBot } from '../runtime/rpc/methods/connector-act'
import type { RpcContext } from '../runtime/rpc/core'
import {
  clearLarkReplyDedupeForTests,
  LARK_LOCAL_REPLY_REQUIRED,
  reactToLarkTurn,
  replyToLarkTurn,
  resolveActiveLarkReplyContext
} from './lark-bot-reply'
import type { LarkAppRuntimeState, LarkHostService } from './lark-host-service'
import type { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_aabbccddeeff0011'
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

    const ctx = await resolveActiveLarkReplyContext(runtime, 'sess-grp', target)
    expect(ctx).not.toBeNull()
    expect(ctx?.destination).toMatchObject({
      kind: 'thread',
      replyToMessageId: 'om_root_grp'
    })

    const res = await replyToLarkTurn(runtime, ctx!, {
      replyId: 'rep-grp-1',
      text: 'Progress update',
      sessionId: 'sess-grp'
    })
    expect(res).toMatchObject({ status: 'posted', place: 'Release Group' })
    expect(client.replyMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'om_root_grp', replyInThread: true })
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

    // 1. Turn woken by Feishu/Lark DM -> allowed.
    const larkWoken = await resolveActiveLarkReplyContext(runtime, 'sess-home', dmTarget, {
      structuredHost: () => ({
        publishedWork: () => ({
          activeTurnOpener: {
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

    // 2. Owner typed locally on Mac Desktop in Home Chat -> strictly refused (returns null).
    const desktopLocal = await resolveActiveLarkReplyContext(runtime, 'sess-home', dmTarget, {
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

    // 3. Fallback path without publishedWork when turn was typed by owner -> strictly refused.
    const fallbackTyped = await resolveActiveLarkReplyContext(runtime, 'sess-home', dmTarget, {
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

  it('deduplicates replies by replyId and maps emoji aliases for local reactions', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const client = makeFakeClient()
    const runtime = makeRuntime(client)
    const ctx = {
      botId: BOT.id,
      botName: BOT.name,
      appId: APP_ID,
      destination: {
        kind: 'chat' as const,
        receiveIdType: 'chat_id' as const,
        receiveId: 'oc_dm_1',
        chatId: 'oc_dm_1',
        label: 'Feishu DM'
      },
      place: 'Feishu DM'
    }

    const [first, second] = await Promise.all([
      replyToLarkTurn(runtime, ctx, { replyId: 'idem-1', text: 'Working on it', sessionId: 's1' }),
      replyToLarkTurn(runtime, ctx, { replyId: 'idem-1', text: 'Working on it', sessionId: 's1' })
    ])
    expect(first).toEqual(second)
    expect(client.sendMessage).toHaveBeenCalledTimes(1)

    // Stub botOfSession via structured registry is bypassed by mocking getConversation on bots?
    // Test reactToLarkTurn directly with a mocked structured host via vi.spyOn on bot-session-tabs.
    const sessionTabs = await import('../bots/bot-session-tabs')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reactToLarkTurn only reads bot.id/name/members from botOfSession.
    vi.spyOn(sessionTabs, 'botOfSession').mockReturnValue(BOT as unknown as Bot)

    const reacted = await reactToLarkTurn(
      runtime,
      'sess-1',
      `lark:${APP_ID}:oc_dm_1:om_msg_99`,
      ':thumbsup:'
    )
    expect(reacted).toEqual({ ok: true })
    expect(client.addReaction).toHaveBeenCalledWith('om_msg_99', 'THUMBSUP')
  })

  it('throws lark_local_reply_required from actAsBot on a Lark turn before touching Orca Cloud', async () => {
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: actAsBot only reads runtime from RpcContext.
    const rpcContext = { runtime } as unknown as RpcContext

    await expect(
      actAsBot(
        {
          sessionId: 'sess-lark',
          verb: 'reply',
          args: { upload: { name: 'report.txt', size: 16 }, postId: 'p1' }
        },
        rpcContext
      )
    ).rejects.toMatchObject({ code: LARK_LOCAL_REPLY_REQUIRED })
    expect(getConnectorCloud).not.toHaveBeenCalled()
  })

  it('routes `orca bot reply --file` to local bots.lark.cliReply on lark_local_reply_required and skips it on non-Lark turns', async () => {
    const dir = await makeTempDir()
    const filePath = join(dir, 'report.txt')
    await writeFile(filePath, 'hello attachment', 'utf8')
    process.env.ORCA_AGENT_SESSION_ID = '55555555-5555-4555-8555-555555555555'
    vi.spyOn(console, 'log').mockImplementation(() => {})

    // 1. Lark-woken turn: connector.act returns lark_local_reply_required -> switches to bots.lark.cliReply.
    const larkCall = vi.fn(async (method: string) => {
      if (method === 'connector.act') {
        throw new RuntimeClientError(
          LARK_LOCAL_REPLY_REQUIRED,
          'Local Feishu / Lark turn requires bots.lark.cliReply.'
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
        callerSessionId: '55555555-5555-4555-8555-555555555555',
        text: 'See attached',
        filePaths: [filePath]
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
})
