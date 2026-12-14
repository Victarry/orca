import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REPEATED_FLAG_SEPARATOR } from '../../cli/arguments/args'
import { dispatch, type HandlerContext } from '../../cli/dispatch/dispatch'
import type { Bot } from '../../shared/bot-types'
import type { RpcContext } from '../runtime/rpc/core'
import { deliverLarkAnswer } from './lark-bridge-delivery'
import { LARK_CLI_RPC_METHODS } from './lark-cli-rpc'
import { clearLarkPartialDeliveriesForTests } from './lark-delivery-ledger'
import type { LarkHostService } from './lark-host-service'
import { LarkApiError } from './lark-http-transport'
import { parseLarkImageDimensions } from './lark-image-dimensions'
import { deliverLarkProactive } from './lark-proactive-delivery'
import type { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_aabbccddeeff0011'

const AGENT_ENV_KEYS = [
  'ORCA_AGENT_SESSION_ID',
  'ORCA_STRUCTURED_SESSION',
  'ORCA_AGENT_SESSION_CALLER_TOKEN',
  'ORCA_AGENT_SESSION_SPAWN_TOKEN',
  'ORCA_BOT_TOOLS_TOKEN',
  'ORCA_TERMINAL_HANDLE',
  'ORCA_AGENT_LAUNCH_TOKEN',
  'ORCA_WORKSPACE_ROOT',
  'ORCA_USER_DATA_PATH'
] as const

const savedEnv = new Map<string, string | undefined>()
const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-lark-r2-delivery-'))
  tempDirs.push(dir)
  return dir
}

/** Minimal valid PNG header with arbitrary width/height in IHDR. */
function makeFakePng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(32)
  // PNG magic
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  // IHDR length = 13
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

/** Minimal valid GIF89a header with arbitrary width/height. */
function makeFakeGif(width: number, height: number): Buffer {
  const buf = Buffer.alloc(16)
  buf.write('GIF89a', 0, 'ascii')
  buf.writeUInt16LE(width, 6)
  buf.writeUInt16LE(height, 8)
  return buf
}

function makeBot(): Bot {
  return {
    id: 'bot-1',
    name: 'OpsBot',
    hostId: 'local',
    folder: 'ops-bot',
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
    larkApps: [{ appId: APP_ID, region: 'feishu' }]
  }
}

beforeEach(() => {
  savedEnv.clear()
  for (const key of AGENT_ENV_KEYS) {
    savedEnv.set(key, process.env[key])
    delete process.env[key]
  }
})

afterEach(async () => {
  vi.restoreAllMocks()
  clearLarkPartialDeliveriesForTests()
  delete process.env.ORCA_TEST_LARK_CONNECTOR
  for (const key of AGENT_ENV_KEYS) {
    const prev = savedEnv.get(key)
    if (prev === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = prev
    }
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Item H: image dimension downgrade, pre-upload before text card & CLI --retry-id (#8)', () => {
  it('auto-downgrades over-dimension PNG (>12000px) and GIF (>2000px) to stream/file BEFORE posting any card', async () => {
    const hugePng = makeFakePng(12_500, 100)
    const hugeGif = makeFakeGif(2_100, 100)
    expect(parseLarkImageDimensions(hugePng)).toEqual({
      format: 'png',
      width: 12_500,
      height: 100
    })
    expect(parseLarkImageDimensions(hugeGif)).toEqual({
      format: 'gif',
      width: 2_100,
      height: 100
    })

    const callOrder: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test client stub implements only outbound upload/send methods.
    const client = {
      uploadImage: vi.fn(async () => {
        callOrder.push('uploadImage')
        return { imageKey: 'img_should_not_be_used' }
      }),
      uploadFile: vi.fn(async ({ fileName }: { fileName: string }) => {
        callOrder.push(`uploadFile:${fileName}`)
        return { fileKey: `fk_${fileName}` }
      }),
      sendMessage: vi.fn(async ({ msgType }: { msgType: string }) => {
        callOrder.push(`sendMessage:${msgType}`)
        return { messageId: `om_${callOrder.length}` }
      }),
      listChats: vi.fn(async () => ({ items: [], hasMore: false }))
    } as unknown as LarkRestClient
    const stateStore = new LarkStateStore(join(await makeTempDir(), 'state.json'))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host stub implements only methods exercised by deliverLarkProactive.
    const host = {
      listAppStates: vi.fn(async () => [
        {
          appId: APP_ID,
          region: 'feishu',
          botId: 'bot-1',
          ownerOpenId: 'ou_owner',
          wsState: 'connected',
          wsHistory: [],
          apiErrors: []
        }
      ]),
      getRestClient: vi.fn(() => client),
      stateStore
    } as unknown as LarkHostService

    const res = await deliverLarkProactive({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub.
      runtime: {
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
      } as never,
      host,
      bot: makeBot(),
      target: 'owner',
      text: 'Charts attached',
      files: [
        { fileName: 'wide.png', bytes: hugePng },
        { fileName: 'anim.gif', bytes: hugeGif }
      ]
    })

    expect(client.uploadImage).not.toHaveBeenCalled()
    expect(client.uploadFile).toHaveBeenCalledTimes(2)
    expect(res.uploadedFiles.map((f) => f.kind)).toEqual(['file', 'file'])
    // Both uploads completed BEFORE the first visible interactive card was posted!
    expect(callOrder).toEqual([
      'uploadFile:wide.png',
      'uploadFile:anim.gif',
      'sendMessage:interactive',
      'sendMessage:file',
      'sendMessage:file'
    ])
  })

  it('auto-downgrades 4xx uploadImage spec rejections before card and posts ZERO orphan card on unrecoverable upload error', async () => {
    const normalPng = makeFakePng(200, 200)
    const callOrder: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test client stub implements only outbound upload/send methods.
    const client = {
      uploadImage: vi.fn(async () => {
        callOrder.push('uploadImage')
        throw new LarkApiError({
          path: '/open-apis/im/v1/images',
          httpStatus: 400,
          code: 234007,
          apiMessage: 'image resolution invalid'
        })
      }),
      uploadFile: vi.fn(async () => {
        callOrder.push('uploadFile')
        return { fileKey: 'fk_downgraded' }
      }),
      sendMessage: vi.fn(async ({ msgType }: { msgType: string }) => {
        callOrder.push(`sendMessage:${msgType}`)
        return { messageId: `om_${callOrder.length}` }
      }),
      listChats: vi.fn(async () => ({ items: [], hasMore: false }))
    } as unknown as LarkRestClient
    const stateStore = new LarkStateStore(join(await makeTempDir(), 'state.json'))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host stub implements only methods exercised by deliverLarkProactive.
    const host = {
      listAppStates: vi.fn(async () => [
        {
          appId: APP_ID,
          region: 'feishu',
          botId: 'bot-1',
          ownerOpenId: 'ou_owner',
          wsState: 'connected',
          wsHistory: [],
          apiErrors: []
        }
      ]),
      getRestClient: vi.fn(() => client),
      stateStore
    } as unknown as LarkHostService

    const res = await deliverLarkProactive({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub.
      runtime: { lookAround: { botOfLook: () => null, botOfTidyUp: () => null } } as never,
      host,
      bot: makeBot(),
      target: 'owner',
      text: 'Downgraded image',
      files: [{ fileName: 'chart.png', bytes: normalPng }]
    })
    expect(res.uploadedFiles).toEqual([
      { fileName: 'chart.png', kind: 'file', key: 'fk_downgraded', messageId: 'om_4' }
    ])
    expect(callOrder).toEqual([
      'uploadImage',
      'uploadFile',
      'sendMessage:interactive',
      'sendMessage:file'
    ])

    // Unrecoverable 500 on uploadFile -> throws BEFORE posting any visible text/card!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test client stub simulates upload failure.
    const failClient = {
      uploadImage: vi.fn(),
      uploadFile: vi.fn(async () => {
        throw new Error('storage 500')
      }),
      sendMessage: vi.fn(),
      replyMessage: vi.fn(),
      listChats: vi.fn(async () => ({ items: [], hasMore: false }))
    } as unknown as LarkRestClient
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host stub wraps failClient.
    const failHost = {
      ...host,
      getRestClient: vi.fn(() => failClient)
    } as unknown as LarkHostService
    await expect(
      deliverLarkProactive({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub.
        runtime: { lookAround: { botOfLook: () => null, botOfTidyUp: () => null } } as never,
        host: failHost,
        bot: makeBot(),
        target: 'owner',
        text: 'Must not orphan',
        files: [{ fileName: 'doc.txt', bytes: Buffer.from('hello') }]
      })
    ).rejects.toThrow(/storage 500/i)
    expect(failClient.sendMessage).not.toHaveBeenCalled()
    expect(failClient.replyMessage).not.toHaveBeenCalled()

    // Direct turn answer (>24KB summary_and_file): uploads reply.md BEFORE sending summary card!
    await expect(
      deliverLarkAnswer(
        failClient,
        { appId: APP_ID, botName: 'OpsBot', chatId: 'oc_1', isGroup: false },
        'x'.repeat(30_000),
        'OpsBot',
        { replyInThreadDisabled: new Set() }
      )
    ).rejects.toThrow(/storage 500/i)
    expect(failClient.sendMessage).not.toHaveBeenCalled()
  })

  it('returns recoverable --retry-id on partial CLI failure, delivers each part once on retry, and rejects payload/target mismatch', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const dir = await makeTempDir()
    await writeFile(join(dir, 'a.txt'), 'file A body', 'utf8')
    await writeFile(join(dir, 'b.txt'), 'file B body', 'utf8')

    let fileSendAttempt = 0
    const sentMessages: { msgType: string; content: Record<string, unknown> }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test client stub implements only uploadFile/sendMessage/listChats.
    const client = {
      uploadFile: vi.fn(async ({ fileName }: { fileName: string }) => ({
        fileKey: `fk_${fileName}`
      })),
      sendMessage: vi.fn(
        async ({ msgType, content }: { msgType: string; content: Record<string, unknown> }) => {
          if (msgType === 'file' && content.file_key === 'fk_b.txt') {
            fileSendAttempt += 1
            if (fileSendAttempt === 1) {
              throw new Error('transient 503 on second attachment')
            }
          }
          sentMessages.push({ msgType, content })
          return { messageId: `om_part_${sentMessages.length}` }
        }
      ),
      listChats: vi.fn(async () => ({ items: [], hasMore: false }))
    } as unknown as LarkRestClient
    const stateStore = new LarkStateStore(join(dir, 'state.json'))
    const bot = makeBot()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host stub implements only methods exercised by CLI send.
    const host = {
      listAppStates: vi.fn(async () => [
        {
          appId: APP_ID,
          region: 'feishu',
          botId: bot.id,
          ownerOpenId: 'ou_owner',
          wsState: 'connected',
          wsHistory: [],
          apiErrors: []
        }
      ]),
      getRestClient: vi.fn(() => client),
      stateStore
    } as unknown as LarkHostService

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local human owner RPC context.
    const rpcCtx = {
      runtime: {
        bots: { assertEnabled: () => {}, enabled: () => true, list: () => [bot] },
        larkHost: host,
        ensureLarkHost: async () => host,
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
      }
    } as unknown as RpcContext

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CLI handlers only invoke client.call.
    const cliClient = {
      call: vi.fn(async (method: string, params: unknown) => {
        const def = LARK_CLI_RPC_METHODS.find((m) => m.name === method)!
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: invokes registered RPC handler.
        const result = await def.handler(params as never, rpcCtx)
        return { id: 'rpc-1', ok: true as const, result, _meta: { runtimeId: 'local' } }
      })
    } as unknown as HandlerContext['client']

    vi.spyOn(console, 'log').mockImplementation(() => {})

    const repeatedFiles = ['a.txt', 'b.txt'].join(REPEATED_FLAG_SEPARATOR)

    // 1. Round 1 fails on 2nd attachment after text card + 1st attachment were posted; returns retryId!
    let retryId = ''
    try {
      await dispatch(['lark', 'send'], {
        client: cliClient,
        cwd: dir,
        json: false,
        flags: new Map<string, string | boolean>([
          ['target', 'owner'],
          ['text', 'Release summary'],
          ['file', repeatedFiles]
        ])
      })
      expect.unreachable('First round should have failed on second attachment')
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      const match = /--retry-id\s+([^\s)]+)/.exec(msg)
      expect(match?.[1]).toBeTruthy()
      retryId = match![1]!
    }
    expect(sentMessages).toHaveLength(2) // text card + a.txt only

    // 2. Reusing retryId with DIFFERENT text is rejected (payload-bound)!
    await expect(
      dispatch(['lark', 'send'], {
        client: cliClient,
        cwd: dir,
        json: false,
        flags: new Map<string, string | boolean>([
          ['target', 'owner'],
          ['text', 'DIFFERENT TEXT'],
          ['file', repeatedFiles],
          ['retry-id', retryId]
        ])
      })
    ).rejects.toThrow(/different Feishu \/ Lark destination or payload/i)

    // 3. Retrying with exact same payload & --retry-id completes ONLY b.txt (each part delivered ONCE total)!
    await dispatch(['lark', 'send'], {
      client: cliClient,
      cwd: dir,
      json: false,
      flags: new Map<string, string | boolean>([
        ['target', 'owner'],
        ['text', 'Release summary'],
        ['file', repeatedFiles],
        ['retry-id', retryId]
      ])
    })
    expect(sentMessages).toHaveLength(3)
    expect(sentMessages.map((m) => m.msgType)).toEqual(['interactive', 'file', 'file'])
    expect(sentMessages[1]?.content).toEqual({ file_key: 'fk_a.txt' })
    expect(sentMessages[2]?.content).toEqual({ file_key: 'fk_b.txt' })
  })
})

describe('Item L: thread root reply preserves reply_in_thread: true even when getMessage omits thread_id (#2)', () => {
  it('keeps strict reply_in_thread=true and returns threadId in receipt when replying to a registered thread root', async () => {
    const dir = await makeTempDir()
    const stateStore = new LarkStateStore(join(dir, 'state.json'))
    stateStore.upsertThread({
      appId: APP_ID,
      threadId: 'omt_root_strict',
      chatId: 'oc_group_1',
      rootMessageId: 'om_root_1',
      botId: 'bot-1',
      now: 1_000
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test client stub implements only getMessage/replyMessage/listChats.
    const client = {
      getMessage: vi.fn(async () => ({
        messageId: 'om_root_1',
        chatId: 'oc_group_1'
        // Intentionally omits threadId — Feishu often omits thread_id on root messages!
      })),
      replyMessage: vi.fn(async () => ({
        messageId: 'om_reply_in_thread_1',
        threadId: 'omt_root_strict'
      })),
      listChats: vi.fn(async () => ({
        items: [{ chatId: 'oc_group_1', name: 'G1' }],
        hasMore: false
      }))
    } as unknown as LarkRestClient
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host stub implements only methods exercised by thread root reply test.
    const host = {
      listAppStates: vi.fn(async () => [
        {
          appId: APP_ID,
          region: 'feishu',
          botId: 'bot-1',
          ownerOpenId: 'ou_owner',
          wsState: 'connected',
          wsHistory: [],
          apiErrors: []
        }
      ]),
      getRestClient: vi.fn(() => client),
      stateStore
    } as unknown as LarkHostService

    const res = await deliverLarkProactive({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub.
      runtime: { lookAround: { botOfLook: () => null, botOfTidyUp: () => null } } as never,
      host,
      bot: makeBot(),
      target: 'omt_root_strict',
      replyTo: 'om_root_1',
      text: 'Stay in thread!'
    })

    expect(client.replyMessage).toHaveBeenCalledTimes(1)
    expect(client.replyMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'om_root_1',
        replyInThread: true
      })
    )
    expect(res.threadId).toBe('omt_root_strict')
    expect(res.messageIds).toEqual(['om_reply_in_thread_1'])

    // If Feishu rejects reply_in_thread=true for this strict thread, refuse rather than posting to main group!
    client.replyMessage = vi.fn(async () => {
      throw new LarkApiError({
        path: '/open-apis/im/v1/messages/om_root_1/reply',
        httpStatus: 400,
        code: 230001,
        apiMessage: 'cannot reply in thread'
      })
    })
    await expect(
      deliverLarkProactive({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime stub.
        runtime: { lookAround: { botOfLook: () => null, botOfTidyUp: () => null } } as never,
        host,
        bot: makeBot(),
        target: 'omt_root_strict',
        replyTo: 'om_root_1',
        text: 'Must not leak to main chat'
      })
    ).rejects.toThrow(/cannot reply in thread/i)
    expect(client.replyMessage).toHaveBeenCalledTimes(1)
  })
})
