import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import {
  LARK_CLI_MAX_CHUNKS_PER_UPLOAD,
  LARK_CLI_MAX_TOTAL_SEND_BYTES
} from '../../shared/rpc-contract/bots-lark-cli-params'
import type { RpcContext } from '../runtime/rpc/core'
import { LARK_CLI_RPC_METHODS } from './lark-cli-rpc'
import { validateTransferredFilesMetadata } from './lark-cli-rpc-payload'
import type { LarkHostService } from './lark-host-service'
import * as uploadStore from './lark-outbound-upload-store'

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

const BOT_SESSION = '55555555-5555-4555-8555-555555555555'
const APP_ID = 'cli_aabbccddeeff0011'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  sessionBotMap.clear()
  uploadStore.clearAllStagedLarkOutboundUploads()
  delete process.env.ORCA_TEST_LARK_CONNECTOR
})

describe('Item E: chunked upload accounting, per-owner quotas, active sweep & post-auth materialization (#5)', () => {
  it('enforces per-owner 4-slot cap without starving another caller and rejects >64 chunks per upload', () => {
    const tiny = Buffer.from('hello').toString('base64')
    // Owner A fills all 4 of its per-owner concurrent upload slots.
    for (let i = 1; i <= uploadStore.LARK_UPLOAD_MAX_CONCURRENT_PER_OWNER; i += 1) {
      uploadStore.stageLarkOutboundUploadChunk({
        ownerKey: 'session:owner-A',
        uploadId: `u-a-${i}`,
        fileName: `a${i}.bin`,
        totalBytes: 5,
        offset: 0,
        contentBase64: tiny
      })
    }
    // Owner A's 5th concurrent upload is rejected.
    expect(() =>
      uploadStore.stageLarkOutboundUploadChunk({
        ownerKey: 'session:owner-A',
        uploadId: 'u-a-5',
        fileName: 'a5.bin',
        totalBytes: 5,
        offset: 0,
        contentBase64: tiny
      })
    ).toThrow(/too many concurrent/i)

    // Owner B is NOT crowded out and can stage cleanly!
    const bRes = uploadStore.stageLarkOutboundUploadChunk({
      ownerKey: 'session:owner-B',
      uploadId: 'u-b-1',
      fileName: 'b1.bin',
      totalBytes: 5,
      offset: 0,
      contentBase64: tiny
    })
    expect(bRes.complete).toBe(true)

    // Exceeding max chunks (64) for a single upload is rejected even for tiny 1-byte chunks.
    const oneByte = Buffer.from('x').toString('base64')
    for (let i = 0; i < LARK_CLI_MAX_CHUNKS_PER_UPLOAD; i += 1) {
      uploadStore.stageLarkOutboundUploadChunk({
        ownerKey: 'session:owner-C',
        uploadId: 'u-many-chunks',
        fileName: 'many.bin',
        totalBytes: LARK_CLI_MAX_CHUNKS_PER_UPLOAD + 1,
        offset: i,
        contentBase64: oneByte
      })
    }
    expect(() =>
      uploadStore.stageLarkOutboundUploadChunk({
        ownerKey: 'session:owner-C',
        uploadId: 'u-many-chunks',
        fileName: 'many.bin',
        totalBytes: LARK_CLI_MAX_CHUNKS_PER_UPLOAD + 1,
        offset: LARK_CLI_MAX_CHUNKS_PER_UPLOAD,
        contentBase64: oneByte
      })
    ).toThrow(/maximum of 64 chunks|too many chunks/i)
  })

  it('rejects duplicate uploadId reuse and combined attachments exceeding 20 MiB without concatenating chunks', () => {
    const chunk11MiB = 11 * 1024 * 1024
    const slice = Buffer.alloc(256 * 1024, 0x41)
    const stageSized = (uploadId: string, fileName: string, totalBytes: number) => {
      for (let offset = 0; offset < totalBytes; offset += slice.byteLength) {
        const len = Math.min(slice.byteLength, totalBytes - offset)
        uploadStore.stageLarkOutboundUploadChunk({
          ownerKey: 'session:owner-A',
          uploadId,
          fileName,
          totalBytes,
          offset,
          contentBase64: slice.subarray(0, len).toString('base64')
        })
      }
    }
    stageSized('u-dup', 'first.bin', 1024)
    expect(() =>
      validateTransferredFilesMetadata(
        [
          { fileName: 'first.bin', uploadId: 'u-dup' },
          { fileName: 'first.bin', uploadId: 'u-dup' }
        ],
        'session:owner-A'
      )
    ).toThrow(/duplicate uploadId/i)

    stageSized('u-big-1', 'big1.bin', chunk11MiB)
    stageSized('u-big-2', 'big2.bin', chunk11MiB)
    expect(chunk11MiB * 2).toBeGreaterThan(LARK_CLI_MAX_TOTAL_SEND_BYTES)
    expect(() =>
      validateTransferredFilesMetadata(
        [
          { fileName: 'big1.bin', uploadId: 'u-big-1' },
          { fileName: 'big2.bin', uploadId: 'u-big-2' }
        ],
        'session:owner-A'
      )
    ).toThrow(/20 MiB per-send limit/i)
  })

  it('authorizes cliSend BEFORE materializing staged chunks (rejected non-owner never triggers Buffer.concat / read)', async () => {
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
      larkApps: [{ appId: APP_ID, region: 'feishu' }]
    }
    sessionBotMap.set(BOT_SESSION, bot.id)
    // Non-owner waking turn -> attempting proactive send to owner MUST fail authorization before chunk concat!
    readBotTurnMock.mockResolvedValue({
      turn: {
        askers: [{ kind: 'person', source: 'lark', userId: 'ou_member', role: 'member' }],
        typedByOwner: false,
        automationRun: false,
        readBack: false,
        wokenAt: {
          source: 'lark',
          placeId: 'oc_group_1',
          messageRef: `lark:${APP_ID}:oc_group_1:om_1`
        }
      },
      conversation: { source: 'lark', externalId: `${APP_ID}:oc_group_1` }
    })

    const ownerKey = `session:${BOT_SESSION}`
    uploadStore.stageLarkOutboundUploadChunk({
      ownerKey,
      uploadId: 'u-pre-auth',
      fileName: 'payload.txt',
      totalBytes: 12,
      offset: 0,
      contentBase64: Buffer.from('secret-bytes', 'utf8').toString('base64')
    })

    const readSpy = vi.spyOn(uploadStore, 'readStagedLarkOutboundUpload')
    const client = {
      uploadFile: vi.fn(),
      sendMessage: vi.fn(),
      listChats: vi.fn(async () => ({ items: [], hasMore: false }))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host stub implements only methods exercised by cliSend.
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
        sessionId: BOT_SESSION,
        orcaSessionId: BOT_SESSION,
        address: `orca_session_id:${BOT_SESSION}`,
        terminalHandle: null,
        paneKey: 'pane-bot',
        workspaceId: 'folder-1'
      }
    } as unknown as RpcContext

    const sendMethod = LARK_CLI_RPC_METHODS.find((m) => m.name === 'bots.lark.cliSend')!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes registered RPC handler with valid BotLarkCliSend payload.
    const sendParams = {
      callerSessionId: BOT_SESSION,
      target: 'owner',
      files: [{ fileName: 'payload.txt', uploadId: 'u-pre-auth' }]
    } as never
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cliSend returns ConnectorLarkResult shape.
    const res = (await sendMethod.handler(sendParams, ctx)) as { ok: boolean; error?: string }

    expect(res.ok).toBe(false)
    expect(readSpy).not.toHaveBeenCalled()
    expect(client.uploadFile).not.toHaveBeenCalled()
    expect(client.sendMessage).not.toHaveBeenCalled()
  })

  it('proactively evicts expired staged uploads via the periodic unref sweep timer without waiting for new uploads', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z'))
    uploadStore.stageLarkOutboundUploadChunk({
      ownerKey: 'session:sweeper',
      uploadId: 'u-stale',
      fileName: 'stale.bin',
      totalBytes: 4,
      offset: 0,
      contentBase64: Buffer.from('abcd').toString('base64')
    })
    expect(
      uploadStore.inspectStagedLarkOutboundUpload({
        ownerKey: 'session:sweeper',
        uploadId: 'u-stale',
        fileName: 'stale.bin'
      }).totalBytes
    ).toBe(4)

    // Advance past 5-minute TTL + sweep interval: periodic timer actively removes the stale upload!
    vi.advanceTimersByTime(
      uploadStore.LARK_UPLOAD_IDLE_TTL_MS + uploadStore.LARK_UPLOAD_SWEEP_INTERVAL_MS + 1_000
    )
    expect(() =>
      uploadStore.inspectStagedLarkOutboundUpload({
        ownerKey: 'session:sweeper',
        uploadId: 'u-stale',
        fileName: 'stale.bin'
      })
    ).toThrow(/not found|expired/i)
  })
})
