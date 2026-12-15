import { mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../bots/bot-look-around-policy'
import type { BotActingTurn } from '../bots/bot-request-asker'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { LARK_CARD_MAX_BYTES } from './lark-cards'
import { LarkApiError } from './lark-http-transport'
import {
  clearLarkPartialDeliveriesForTests,
  deliverAutomationToLark,
  deliverLarkPayload,
  deliverLarkProactive,
  LARK_OUTBOUND_MAX_FILE_BYTES,
  LARK_OUTBOUND_MAX_IMAGE_BYTES,
  normalizeLarkEmoji
} from './lark-proactive-delivery'
import type { LarkAppRuntimeState, LarkHostService } from './lark-host-service'
import type { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
const APP_1 = 'cli_aabbccddeeff0011'
const APP_2 = 'cli_aabbccddeeff0022'

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-lark-proactive-'))
  tempDirs.push(dir)
  return dir
}

function makeBot(members: Bot['members'] = []): Pick<Bot, 'id' | 'name' | 'members'> {
  return { id: 'bot-1', name: 'OpsBot', members }
}

function makeAppState(overrides: Partial<LarkAppRuntimeState> = {}): LarkAppRuntimeState {
  return {
    appId: APP_1,
    region: 'feishu',
    botId: 'bot-1',
    ownerOpenId: 'ou_owner_1',
    autoReplyChatIds: [],
    wsState: 'connected',
    wsHistory: [],
    apiErrors: [],
    ...overrides
  }
}

function makeOwnerTurn(overrides: Partial<BotActingTurn> = {}): BotActingTurn {
  return {
    rootItemId: 'root-1',
    askers: [{ kind: 'owner' }],
    askedBy: [{ kind: 'owner' }],
    request: 'push update',
    actingOnRequestId: null,
    requestIds: [],
    wokenAt: null,
    ...overrides
  }
}

function makeFakeClient() {
  const sendMessage = vi.fn(async () => ({ messageId: 'om_sent_1' }))
  const replyMessage = vi.fn(async () => ({ messageId: 'om_reply_1' }))
  const uploadImage = vi.fn(async () => ({ imageKey: 'img_v3_001' }))
  const uploadFile = vi.fn(async () => ({ fileKey: 'file_v3_001' }))
  const getMessage = vi.fn(async (messageId: string) => ({
    messageId,
    chatId: 'oc_joined_1',
    msgType: 'text'
  }))
  const getChatInfo = vi.fn(async (chatId: string) => ({
    chatId,
    chatMode: 'group',
    name: 'Release Room'
  }))
  const listChatMembers = vi.fn(async () => ({ items: [], hasMore: false }))
  const listChats = vi.fn(async () => ({
    items: [{ chatId: 'oc_joined_1', name: 'Release Room' }],
    hasMore: false
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test LarkRestClient stub only implements the messaging/upload methods under test.
  return {
    sendMessage,
    replyMessage,
    uploadImage,
    uploadFile,
    getMessage,
    getChatInfo,
    listChatMembers,
    listChats
  } as unknown as LarkRestClient & {
    sendMessage: ReturnType<typeof vi.fn>
    replyMessage: ReturnType<typeof vi.fn>
    uploadImage: ReturnType<typeof vi.fn>
    uploadFile: ReturnType<typeof vi.fn>
    getMessage: ReturnType<typeof vi.fn>
    getChatInfo: ReturnType<typeof vi.fn>
    listChatMembers: ReturnType<typeof vi.fn>
    listChats: ReturnType<typeof vi.fn>
  }
}

function makeHost(apps: LarkAppRuntimeState[], clients: Record<string, LarkRestClient>) {
  const stateStore = new LarkStateStore(':memory:')
  return {
    stateStore,
    listAppStates: vi.fn(async (botId?: string) =>
      botId ? apps.filter((entry) => entry.botId === botId) : apps
    ),
    getRestClient: vi.fn((appId: string) => clients[appId] ?? null),
    credentialStore: {
      getApp: vi.fn(async () => null)
    }
  }
}

function makeLookAroundRuntime(mode: 'normal' | 'look' | 'tidy' = 'normal') {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: guard only reads botOfLook and botOfTidyUp on runtime.lookAround.
  return {
    lookAround: {
      botOfLook: () => (mode === 'look' ? 'bot-1' : null),
      botOfTidyUp: () => (mode === 'tidy' ? 'bot-1' : null)
    }
  } as unknown as Pick<OrcaRuntimeService, 'lookAround'>
}

afterEach(async () => {
  clearLarkPartialDeliveriesForTests()
  vi.restoreAllMocks()
  delete process.env.ORCA_TEST_LARK_CONNECTOR
  delete process.env.ORCA_LARK_CONNECTOR
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('normalizeLarkEmoji', () => {
  it('maps Slack-style aliases and preserves native uppercase Lark emoji types', () => {
    expect(normalizeLarkEmoji(':thumbsup:')).toBe('THUMBSUP')
    expect(normalizeLarkEmoji('thumbsup')).toBe('THUMBSUP')
    expect(normalizeLarkEmoji(':eyes:')).toBe('OnIt')
    expect(normalizeLarkEmoji(':white_check_mark:')).toBe('DONE')
    expect(normalizeLarkEmoji('EYES')).toBe('EYES')
    expect(normalizeLarkEmoji('THUMBSUP')).toBe('THUMBSUP')
    expect(normalizeLarkEmoji('CUSTOM_BADGE')).toBe('CUSTOM_BADGE')
    expect(() => normalizeLarkEmoji('   ')).toThrow(/blank/i)
  })
})

describe('deliverLarkProactive', () => {
  it('resolves owner, joined chat, thread, and authorized member targets, and requires --app for multi-app bots', async () => {
    const client = makeFakeClient()
    const host = makeHost([makeAppState()], { [APP_1]: client })
    host.stateStore.upsertThread({
      appId: APP_1,
      threadId: 'omt_thread_1',
      rootMessageId: 'om_root_1',
      chatId: 'oc_joined_1',
      botId: 'bot-1'
    })
    const bot = makeBot([{ id: 'ou_member_1', name: 'Alice', source: 'lark', workspaceId: APP_1 }])
    const runtime = makeLookAroundRuntime('normal')
    const readTurn = vi.fn(async () => ({ turn: makeOwnerTurn(), conversation: null }))

    const ownerRes = await deliverLarkProactive({
      runtime,
      host,
      bot,
      target: 'owner',
      text: 'Deploy complete',
      callerSessionId: 'sess-1',
      readTurn
    })
    expect(ownerRes.receiveIdType).toBe('open_id')
    expect(ownerRes.receiveId).toBe('ou_owner_1')
    expect(client.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        receiveIdType: 'open_id',
        receiveId: 'ou_owner_1',
        msgType: 'interactive'
      })
    )

    await deliverLarkProactive({
      runtime,
      host,
      bot,
      target: 'oc_joined_1',
      text: 'Plain update',
      mode: 'plain',
      callerSessionId: 'sess-1',
      readTurn
    })
    expect(client.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        receiveIdType: 'chat_id',
        receiveId: 'oc_joined_1',
        msgType: 'text',
        content: { text: 'Plain update' }
      })
    )

    // Explicit thread target enforces reply_in_thread=true and refuses (never downgrades to main chat) on 4xx rejection.
    client.replyMessage.mockResolvedValueOnce({
      messageId: 'om_thread_ok',
      threadId: 'omt_thread_1'
    })
    const threadRes = await deliverLarkProactive({
      runtime,
      host,
      bot,
      target: 'omt_thread_1',
      text: 'Thread follow-up',
      callerSessionId: 'sess-1',
      readTurn
    })
    expect(threadRes.messageIds).toEqual(['om_thread_ok'])
    expect(threadRes.threadId).toBe('omt_thread_1')
    expect(client.replyMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ messageId: 'om_root_1', replyInThread: true })
    )

    client.replyMessage.mockClear()
    client.replyMessage.mockRejectedValueOnce(
      new LarkApiError({
        path: '/open-apis/im/v1/messages/om_root_1/reply',
        httpStatus: 400,
        code: 230001,
        apiMessage: 'no thread'
      })
    )
    await expect(
      deliverLarkProactive({
        runtime,
        host,
        bot,
        target: 'omt_thread_1',
        text: 'Thread strict fail',
        callerSessionId: 'sess-1',
        readTurn
      })
    ).rejects.toThrow(/no thread/i)
    expect(client.replyMessage).toHaveBeenCalledTimes(1)
    expect(client.replyMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'om_root_1', replyInThread: true })
    )

    await deliverLarkProactive({
      runtime,
      host,
      bot,
      target: 'ou_member_1',
      text: 'Hi Alice',
      callerSessionId: 'sess-1',
      readTurn
    })
    expect(client.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ receiveIdType: 'open_id', receiveId: 'ou_member_1' })
    )

    // Multiple apps without --app must error clearly; explicit --app succeeds.
    const multiHost = makeHost([makeAppState({ appId: APP_1 }), makeAppState({ appId: APP_2 })], {
      [APP_1]: client,
      [APP_2]: client
    })
    await expect(
      deliverLarkProactive({ host: multiHost, bot, target: 'owner', text: 'hello' })
    ).rejects.toThrow(/--app/)
    await expect(
      deliverLarkProactive({ host: multiHost, bot, target: 'owner', appId: APP_2, text: 'hello' })
    ).resolves.toMatchObject({ appId: APP_2 })
  })

  it('enforces prompt-injection whitelist and rejects stranger ou_, unjoined chats, look-around, and untrusted turns', async () => {
    const client = makeFakeClient()
    const host = makeHost([makeAppState()], { [APP_1]: client })
    const bot = makeBot([{ id: 'ou_member_1', name: 'Alice', source: 'lark', workspaceId: APP_1 }])
    const ownerRead = vi.fn(async () => ({
      turn: makeOwnerTurn({
        wokenAt: {
          source: 'lark',
          placeId: 'oc_waking_dm',
          messageRef: `lark:${APP_1}:oc_waking_dm:om_wake_1`
        }
      }),
      conversation: { source: 'lark' as const, externalId: `${APP_1}:oc_waking_dm` }
    }))

    // Stranger open_id is strictly rejected.
    await expect(
      deliverLarkProactive({
        runtime: makeLookAroundRuntime('normal'),
        host,
        bot,
        target: 'ou_stranger_999',
        text: 'spam',
        callerSessionId: 'sess-1',
        readTurn: ownerRead
      })
    ).rejects.toThrow(/Refused to send/)

    // Unjoined chat that is NOT the waking chat is rejected.
    await expect(
      deliverLarkProactive({
        runtime: makeLookAroundRuntime('normal'),
        host,
        bot,
        target: 'oc_stranger_group',
        text: 'spam',
        callerSessionId: 'sess-1',
        readTurn: ownerRead
      })
    ).rejects.toThrow(/Refused to send/)

    // Waking chat is allowed even though listChats does not contain it.
    await expect(
      deliverLarkProactive({
        runtime: makeLookAroundRuntime('normal'),
        host,
        bot,
        target: 'oc_waking_dm',
        text: 'ok in waking chat',
        callerSessionId: 'sess-1',
        readTurn: ownerRead
      })
    ).resolves.toMatchObject({ receiveId: 'oc_waking_dm' })

    // Look-around and tidy-up sessions are strictly rejected.
    await expect(
      deliverLarkProactive({
        runtime: makeLookAroundRuntime('look'),
        host,
        bot,
        target: 'owner',
        text: 'nope',
        callerSessionId: 'sess-look',
        readTurn: ownerRead
      })
    ).rejects.toThrow(LOOK_AROUND_REFUSAL)

    await expect(
      deliverLarkProactive({
        runtime: makeLookAroundRuntime('tidy'),
        host,
        bot,
        target: 'owner',
        text: 'nope',
        callerSessionId: 'sess-tidy',
        readTurn: ownerRead
      })
    ).rejects.toThrow(REPLY_ONLY_REFUSAL)

    // Untrusted / external non-owner turn is rejected.
    await expect(
      deliverLarkProactive({
        runtime: makeLookAroundRuntime('normal'),
        host,
        bot,
        target: 'owner',
        text: 'exfiltrate',
        callerSessionId: 'sess-ext',
        readTurn: async () => ({
          turn: makeOwnerTurn({
            askers: [
              {
                kind: 'person',
                source: 'slack',
                userId: 'U_EXTERNAL',
                workspaceId: 'T1',
                role: null
              }
            ]
          }),
          conversation: null
        })
      })
    ).rejects.toThrow(/external or non-owner/i)

    expect(client.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('degrades >24 KB cards to summary card + reply.md, uploads image vs file by signature, and rejects >20 MiB', async () => {
    const dir = await makeTempDir()
    const imgPath = join(dir, 'chart.bin')
    const pdfPath = join(dir, 'fake-png.png')
    const bigPath = join(dir, 'huge.bin')
    await writeFile(imgPath, PNG_BYTES)
    await writeFile(pdfPath, Buffer.from('%PDF-1.7 not a png'))
    await writeFile(bigPath, Buffer.alloc(0))
    await truncate(bigPath, LARK_OUTBOUND_MAX_FILE_BYTES + 1)

    const client = makeFakeClient()
    const host = makeHost([makeAppState()], { [APP_1]: client })
    const bot = makeBot()

    // >24 KB text sends summary card + uploads reply.md as file.
    const longMarkdown = 'Long report line with details.\n'.repeat(1_200)
    expect(Buffer.byteLength(longMarkdown, 'utf8')).toBeGreaterThan(LARK_CARD_MAX_BYTES)
    const longRes = await deliverLarkProactive({
      host,
      bot,
      target: 'owner',
      text: longMarkdown
    })
    expect(longRes.truncatedToReplyMd).toBe(true)
    expect(client.uploadFile).toHaveBeenCalledWith(
      expect.objectContaining({ fileName: 'reply.md', fileType: 'stream' })
    )
    expect(client.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ msgType: 'interactive' })
    )
    expect(client.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ msgType: 'file', content: { file_key: 'file_v3_001' } })
    )

    // Image signature -> uploadImage (even with .bin extension); non-image -> uploadFile (even with .png extension).
    client.sendMessage.mockClear()
    client.uploadFile.mockClear()
    const mediaRes = await deliverLarkProactive({
      host,
      bot,
      target: 'owner',
      filePaths: [imgPath, pdfPath]
    })
    expect(client.uploadImage).toHaveBeenCalledTimes(1)
    expect(client.uploadFile).toHaveBeenCalledTimes(1)
    expect(mediaRes.uploadedFiles.map((f) => [f.fileName, f.kind])).toEqual([
      ['chart.bin', 'image'],
      ['fake-png.png', 'file']
    ])

    // >20 MiB file fails before sending anything.
    client.sendMessage.mockClear()
    await expect(
      deliverLarkProactive({
        host,
        bot,
        target: 'owner',
        text: 'should not post',
        filePaths: [bigPath]
      })
    ).rejects.toThrow(/20 MiB/)
    expect(client.sendMessage).not.toHaveBeenCalled()
  })

  it('delivers automation results via deliverAutomationToLark for owner and appId:chatId targets', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const client = makeFakeClient()
    const host = makeHost([makeAppState()], { [APP_1]: client })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverAutomationToLark only reads stateStore, listAppStates, getRestClient, and credentialStore.
    const larkHost = host as unknown as LarkHostService
    const runtime = {
      larkHost,
      ensureLarkHost: vi.fn(async () => larkHost)
    }

    const okOwner = await deliverAutomationToLark(
      runtime,
      makeBot(),
      'owner',
      'Daily summary body',
      'Morning Brief'
    )
    expect(okOwner).toEqual({ ok: true })
    expect(client.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ receiveIdType: 'open_id', receiveId: 'ou_owner_1' })
    )

    const bad = await deliverAutomationToLark(runtime, makeBot(), 'ou_not_allowed', 'Body')
    expect(bad.ok).toBe(false)
  })

  it('rejects --reply-to when actual message destination mismatches nominal target or is unauthorized (P1 #2)', async () => {
    const client = makeFakeClient()
    const host = makeHost([makeAppState()], { [APP_1]: client })
    const bot = makeBot()
    const runtime = makeLookAroundRuntime('normal')
    const ownerRead = vi.fn(async () => ({ turn: makeOwnerTurn(), conversation: null }))

    // Message actually lives in another group oc_other_group, while nominal target claims "owner".
    client.getMessage.mockResolvedValueOnce({
      messageId: 'om_in_group_B',
      chatId: 'oc_other_group',
      msgType: 'text'
    })
    client.getChatInfo.mockResolvedValueOnce({
      chatId: 'oc_other_group',
      chatMode: 'group',
      name: 'Secret Group B'
    })

    await expect(
      deliverLarkProactive({
        runtime,
        host,
        bot,
        target: 'owner',
        replyTo: 'om_in_group_B',
        text: 'spoofed reply',
        callerSessionId: 'sess-1',
        readTurn: ownerRead
      })
    ).rejects.toThrow(/does not match reply-to/i)
    expect(client.replyMessage).not.toHaveBeenCalled()
    expect(client.sendMessage).not.toHaveBeenCalled()

    // Message in an unjoined group is refused even when target names that group.
    client.getMessage.mockResolvedValueOnce({
      messageId: 'om_unjoined',
      chatId: 'oc_unjoined',
      msgType: 'text'
    })
    await expect(
      deliverLarkProactive({
        runtime,
        host,
        bot,
        target: 'oc_unjoined',
        replyTo: 'om_unjoined',
        text: 'nope',
        callerSessionId: 'sess-1',
        readTurn: ownerRead
      })
    ).rejects.toThrow(/unauthorized chat/i)

    // Matching joined group succeeds and receipt records actual chat destination.
    client.getMessage.mockResolvedValueOnce({
      messageId: 'om_joined_msg',
      chatId: 'oc_joined_1',
      msgType: 'text'
    })
    const okRes = await deliverLarkProactive({
      runtime,
      host,
      bot,
      target: 'oc_joined_1',
      replyTo: 'om_joined_msg',
      text: 'legit reply',
      callerSessionId: 'sess-1',
      readTurn: ownerRead
    })
    expect(okRes).toMatchObject({
      target: 'oc_joined_1',
      receiveIdType: 'reply',
      receiveId: 'om_joined_msg'
    })
  })

  it('rejects symlinks and out-of-bounds host filePaths while allowing cross-machine transferred bytes (P1 #5)', async () => {
    const allowedDir = await makeTempDir()
    const outsideDir = await makeTempDir()
    const secretFile = join(outsideDir, 'apps.enc')
    const linkInside = join(allowedDir, 'escape.txt')
    await writeFile(secretFile, 'encrypted-secret')
    await symlink(secretFile, linkInside)

    const client = makeFakeClient()
    const host = makeHost([makeAppState()], { [APP_1]: client })
    const bot = makeBot()

    // Symlink inside allowed dir pointing to outside secret -> rejected.
    await expect(
      deliverLarkProactive({
        host,
        bot,
        target: 'owner',
        text: 'should not send',
        filePaths: [linkInside],
        allowedFileRoots: [allowedDir]
      })
    ).rejects.toThrow(/symbolic link/i)

    // Direct path outside allowed roots -> rejected.
    await expect(
      deliverLarkProactive({
        host,
        bot,
        target: 'owner',
        text: 'should not send',
        filePaths: [secretFile],
        allowedFileRoots: [allowedDir]
      })
    ).rejects.toThrow(/outside allowed/i)
    expect(client.sendMessage).not.toHaveBeenCalled()

    // Transferred raw bytes work without any host filesystem path existing.
    const crossMachine = await deliverLarkProactive({
      host,
      bot,
      target: 'owner',
      files: [{ fileName: 'mac-only-file.png', bytes: PNG_BYTES }]
    })
    expect(crossMachine.uploadedFiles).toEqual([
      { fileName: 'mac-only-file.png', kind: 'image', key: 'img_v3_001', messageId: 'om_sent_1' }
    ])
  })

  it('enforces Feishu upload spec: rejects 0-byte, uploads mp4 as stream/file, downgrades 12 MiB PNG to file, and retries partial failure idempotently (P1 #8)', async () => {
    const client = makeFakeClient()
    const dest = {
      kind: 'open_id' as const,
      receiveIdType: 'open_id' as const,
      receiveId: 'ou_owner_1',
      label: 'owner (ou_owner_1)'
    }

    // 1. 0-byte attachment rejected before posting text card.
    await expect(
      deliverLarkPayload({
        client,
        appId: APP_1,
        botName: 'OpsBot',
        destination: dest,
        text: 'Card must not be sent',
        files: [{ fileName: 'empty.txt', bytes: Buffer.alloc(0) }]
      })
    ).rejects.toThrow(/empty \(0 bytes\)/i)
    expect(client.sendMessage).not.toHaveBeenCalled()

    // 2. MP4 uses fileType: 'stream' + msgType: 'file' (avoids Feishu 230055).
    // 3. 12 MiB valid PNG (> 10 MiB image cap, <= 20 MiB file cap) auto-downgrades to uploadFile('stream') + msgType 'file'.
    const bigPng = Buffer.alloc(LARK_OUTBOUND_MAX_IMAGE_BYTES + 2 * 1024 * 1024, 0)
    PNG_BYTES.copy(bigPng, 0)
    const specRes = await deliverLarkPayload({
      client,
      appId: APP_1,
      botName: 'OpsBot',
      destination: dest,
      files: [
        { fileName: 'demo.mp4', bytes: Buffer.from('fake-mp4-data') },
        { fileName: 'huge-diagram.png', bytes: bigPng }
      ]
    })
    expect(client.uploadImage).not.toHaveBeenCalled()
    expect(client.uploadFile).toHaveBeenCalledTimes(2)
    expect(client.uploadFile).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ fileName: 'demo.mp4', fileType: 'stream' })
    )
    expect(client.uploadFile).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ fileName: 'huge-diagram.png', fileType: 'stream' })
    )
    expect(specRes.uploadedFiles.map((f) => [f.fileName, f.kind])).toEqual([
      ['demo.mp4', 'file'],
      ['huge-diagram.png', 'file']
    ])

    // 4. Partial failure retry with same replyId skips already-posted card and first attachment.
    client.sendMessage.mockReset()
    client.uploadFile.mockReset()
    client.uploadImage.mockReset()
    client.sendMessage
      .mockResolvedValueOnce({ messageId: 'om_card_1' })
      .mockResolvedValueOnce({ messageId: 'om_att_0' })
      .mockRejectedValueOnce(new Error('transient_network_error'))
      .mockResolvedValueOnce({ messageId: 'om_att_1' })
    client.uploadFile.mockResolvedValue({ fileKey: 'file_k' })

    const retryInput = {
      client,
      appId: APP_1,
      botName: 'OpsBot',
      destination: dest,
      text: 'Summary card',
      replyId: 'rep-partial-1',
      files: [
        { fileName: 'part1.txt', bytes: Buffer.from('one') },
        { fileName: 'part2.txt', bytes: Buffer.from('two') }
      ]
    }
    await expect(deliverLarkPayload(retryInput)).rejects.toThrow(/transient_network_error/)
    expect(client.sendMessage).toHaveBeenCalledTimes(3)

    // Retry with same replyId: ONLY sends missing part2.txt (1 sendMessage call, 0 duplicate cards).
    const recovered = await deliverLarkPayload(retryInput)
    expect(client.sendMessage).toHaveBeenCalledTimes(4)
    expect(recovered.messageIds).toEqual(['om_card_1', 'om_att_0', 'om_att_1'])
    expect(recovered.uploadedFiles.map((f) => f.messageId)).toEqual(['om_att_0', 'om_att_1'])
  })

  it('uses replyMessageId instead of withdrawn rootMessageId for proactive thread sends (R2 P1 #2)', async () => {
    const client = makeFakeClient()
    const host = makeHost([makeAppState()], { [APP_1]: client })
    host.stateStore.upsertThread({
      appId: APP_1,
      threadId: 'omt_withdrawn_1',
      rootMessageId: 'om_withdrawn_root',
      replyMessageId: 'om_visible_q',
      chatId: 'oc_joined_1',
      botId: 'bot-1'
    })
    client.replyMessage.mockImplementation(async (params: { messageId: string }) => {
      if (params.messageId === 'om_withdrawn_root') {
        throw new LarkApiError({
          path: '/open-apis/im/v1/messages/om_withdrawn_root/reply',
          httpStatus: 400,
          code: 230011,
          apiMessage: 'message withdrawn'
        })
      }
      return { messageId: 'om_sent_to_q', threadId: 'omt_withdrawn_1' }
    })

    const res = await deliverLarkProactive({
      runtime: makeLookAroundRuntime('normal'),
      host,
      bot: makeBot(),
      target: 'omt_withdrawn_1',
      text: 'Proactive thread update',
      callerSessionId: 'sess-1',
      readTurn: vi.fn(async () => ({ turn: makeOwnerTurn(), conversation: null }))
    })

    expect(res.receiveIdType).toBe('reply')
    expect(res.receiveId).toBe('om_visible_q')
    expect(res.threadId).toBe('omt_withdrawn_1')
    expect(res.messageIds).toEqual(['om_sent_to_q'])
    expect(client.replyMessage).toHaveBeenCalledTimes(1)
    expect(client.replyMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'om_visible_q', replyInThread: true })
    )
    expect(client.replyMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'om_withdrawn_root' })
    )
  })
})
