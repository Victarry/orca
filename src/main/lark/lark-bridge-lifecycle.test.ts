import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { DeliveryReceipts } from '../external-conversations/external-conversation-delivery-receipts'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { LarkBridge } from './lark-bridge'
import type { LarkAppCredential } from './lark-credential-store'
import { LarkApiError } from './lark-http-transport'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage, LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_aabbccddeeff0011'

const dirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-lark-bridge-life-'))
  dirs.push(dir)
  return dir
}

function makeDeferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function makeRouted(messageId: string, chatId = 'oc_dm_1'): LarkRoutedMessage {
  const app: LarkAppCredential = {
    appId: APP_ID,
    appSecret: 'sec_1',
    region: 'feishu',
    botId: 'bot-1',
    ownerOpenId: 'ou_owner',
    updatedAt: '2026-12-14T00:00:00Z'
  }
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
    updatedAt: 1
  }
  return {
    app,
    bot,
    role: 'owner',
    isGroup: false,
    text: 'hello bot',
    teammateContext: [],
    event: {
      appId: APP_ID,
      eventId: `ev_${messageId}`,
      messageId,
      chatId,
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      senderType: 'user',
      mentions: [],
      msgType: 'text',
      content: JSON.stringify({ text: 'hello bot' })
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Item J: final async commit & direct reply unbind/revoke lifecycle guards (#10)', () => {
  it('aborts and never wakes the bot if the app is unbound or sender revoked while awaiting botChatFor in the seam', async () => {
    const dir = makeTempDir()
    const stateStore = new LarkStateStore(join(dir, 'state.json'))
    const store = {
      getAllWorktreeMeta: () => ({}),
      getAllWorktreeMetaForHost: () => ({}),
      getFolderWorkspaces: () => [],
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getRepos: () => []
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pass-through DeliveryReceipts stub for seam unit test.
    const receipts = {
      run: <T>(_k: unknown, _id: unknown, _m: unknown, _a: unknown, work: () => Promise<T>) =>
        work()
    } as unknown as DeliveryReceipts
    const seam = new ExternalConversationSeam({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal seam store stub.
      store: store as never,
      receipts,
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      onWorkspaceRemoved: () => () => {}
    })

    const sendChatMessage = vi.fn(async () => ({ outcome: 'accepted' as const }))
    const botChatGate = makeDeferred<{
      sessionId: string
      worktreeId: string
      bot: { kind: 'bot-chat'; botId: string }
    }>()
    let authorized = true

    const botOpen = vi.fn(async () => botChatGate.promise)
    const chatHost = {
      sendMessage: sendChatMessage,
      respondToPrompt: vi.fn(),
      cancel: vi.fn(),
      subscribeTurnCompletions: () => () => {},
      journalReads: () => ({ read: async () => [] }),
      currentWork: () => undefined,
      publishedWork: () => undefined,
      conversation: () => undefined,
      deps: { store: { getConversation: () => null, listConversations: () => [] } }
    }
    const host: ExternalConversationHost = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ConversationBots stub exercising botChatFor.
      bots: {
        refusal: () => null,
        // Blocks inside botChatFor while we unbind / revoke!
        open: botOpen,
        workLinks: async () => []
      } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ConversationChatHost stub for seam unit test.
      chat: {
        current: () => chatHost,
        ensure: async () => chatHost,
        onChanged: () => () => {}
      } as never
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test client stub implements only methods exercised by LarkBridge.
    const client = {
      addReaction: vi.fn(async () => ({ reactionId: 'r_1' })),
      sendMessage: vi.fn(async () => ({ messageId: 'om_thinking_1' })),
      patchCardMessage: vi.fn(async () => {}),
      deleteMessage: vi.fn(async () => {}),
      replyMessage: vi.fn(async () => ({ messageId: 'om_reply_1' }))
    } as unknown as LarkRestClient
    let activeClient: LarkRestClient | null = client

    const bridge = new LarkBridge({
      seam: () => seam,
      host: () => host,
      stateStore,
      getClient: (appId) => (appId === APP_ID ? activeClient : null),
      listConnectedAppIds: () => (activeClient ? [APP_ID] : []),
      getBotNameForApp: () => 'OpsBot',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal router stub.
      getRouter: () => ({ clearPendingPrompts: () => {} }) as unknown as LarkRouter,
      isAuthorizedStillValid: () => authorized
    })

    // Case 1: Unbind app (bridge.clearApp) while seam is awaiting host.bots.open -> bot MUST NOT wake!
    const dispatchPromise = bridge.dispatchInbound(makeRouted('om_unbind_wait'))
    await vi.waitFor(() => expect(botOpen).toHaveBeenCalledTimes(1))
    activeClient = null
    bridge.clearApp(APP_ID)
    botChatGate.resolve({
      sessionId: 'sess-bot-1',
      worktreeId: 'wt-1',
      bot: { kind: 'bot-chat', botId: 'bot-1' }
    })
    await dispatchPromise
    expect(sendChatMessage).not.toHaveBeenCalled()

    // Case 2: Reconnect app, then revoke sender authorization while awaiting host.bots.open -> bot MUST NOT wake!
    activeClient = client
    const gate2 = makeDeferred<{
      sessionId: string
      worktreeId: string
      bot: { kind: 'bot-chat'; botId: string }
    }>()
    botOpen.mockImplementationOnce(async () => gate2.promise)
    const dispatch2 = bridge.dispatchInbound(makeRouted('om_revoke_wait'))
    await vi.waitFor(() => expect(botOpen).toHaveBeenCalledTimes(2))
    authorized = false
    gate2.resolve({
      sessionId: 'sess-bot-1',
      worktreeId: 'wt-1',
      bot: { kind: 'bot-chat', botId: 'bot-1' }
    })
    await dispatch2
    expect(sendChatMessage).not.toHaveBeenCalled()
    seam.dispose('connectors_disabled')
  })

  it('cancels direct turn-ended fallback reply when the app is unbound while awaiting in-place status card PATCH', async () => {
    const dir = makeTempDir()
    const stateStore = new LarkStateStore(join(dir, 'state.json'))
    const patchGate = makeDeferred<void>()

    const sendMessageMock = vi.fn(async () => ({ messageId: 'om_status_1' }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test client stub implements only methods exercised by turn-ended race.
    const client = {
      addReaction: vi.fn(async () => ({ reactionId: 'r_2' })),
      sendMessage: sendMessageMock,
      patchCardMessage: vi.fn(async () => {
        await patchGate.promise
        throw new LarkApiError({
          httpStatus: 400,
          code: 230072,
          apiMessage: 'card expired',
          path: '/open-apis/im/v1/messages/om_status_1'
        })
      }),
      deleteMessage: vi.fn(async () => {}),
      replyMessage: vi.fn(async () => ({ messageId: 'om_reply_should_not_send' }))
    } as unknown as LarkRestClient
    let activeClient: LarkRestClient | null = client

    let seamListener: ((event: unknown) => void) | undefined
    const seamStub = {
      watch: vi.fn((_host: unknown, listener: (event: unknown) => void) => {
        seamListener = listener
        return () => {}
      }),
      linkedChat: () => null,
      start: vi.fn(async () => ({ initial: { outcome: 'accepted' as const } }))
    }

    const bridge = new LarkBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: focused seam stub for turn-ended race.
      seam: () => seamStub as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host is unused when seam is stubbed.
      host: () => ({}) as ExternalConversationHost,
      stateStore,
      getClient: (appId) => (appId === APP_ID ? activeClient : null),
      listConnectedAppIds: () => (activeClient ? [APP_ID] : []),
      getBotNameForApp: () => 'OpsBot',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal router stub.
      getRouter: () => ({ clearPendingPrompts: () => {} }) as unknown as LarkRouter
    })
    bridge.startWatching()
    await bridge.dispatchInbound(makeRouted('om_in_1', 'oc_dm_race'))
    // Reset sendMessage call count after the initial Thinking status card.
    sendMessageMock.mockClear()

    // Trigger direct turn-ended reply (replyJournal is absent, so bridge uses direct deliverLarkAnswer).
    seamListener?.({
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId: `${APP_ID}:oc_dm_race` },
      lastAssistantMessage: 'Final answer that must not send after unbind'
    })

    // Wait until bridge enters `await client.patchCardMessage('om_status_1', ...)`.
    await vi.waitFor(() =>
      expect(client.patchCardMessage).toHaveBeenCalledWith('om_status_1', expect.anything())
    )

    // Unbind the app right inside the await patchCardMessage window!
    activeClient = null
    bridge.clearApp(APP_ID)
    patchGate.resolve()
    await patchGate.promise
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve()
    }

    // Zero deleteMessage calls and zero fallback reply messages sent after unbind!
    expect(client.deleteMessage).not.toHaveBeenCalled()
    expect(client.sendMessage).not.toHaveBeenCalled()
    expect(client.replyMessage).not.toHaveBeenCalled()
  })
})
