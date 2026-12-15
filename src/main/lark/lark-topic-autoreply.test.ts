import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { LarkBridge } from './lark-bridge'
import type { LarkAppCredential } from './lark-credential-store'
import { larkConversationExternalId } from './lark-message-text'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage, LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_a1b2c3d4e5f60001'

function makeApp(): LarkAppCredential {
  return {
    appId: APP_ID,
    appSecret: 'sec_test',
    region: 'feishu',
    botId: 'bot-scout',
    ownerOpenId: 'ou_owner_ada',
    botOpenId: 'ou_bot_scout',
    botName: 'Scout',
    autoReplyChatIds: ['oc_topic_auto'],
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
}

function makeHarness(
  options: {
    getMessageItems?: (messageId: string) => Promise<LarkListedMessage[]>
    replyDelayMs?: number
    replyThreadId?: (messageId: string) => string | undefined
  } = {}
) {
  const stateStore = new LarkStateStore(':memory:')
  const linked = new Set<string>()
  const starts: { externalId: string; prompt: string }[] = []
  const sends: { externalId: string; text: string }[] = []
  const replyCalls: { messageId: string; replyInThread?: boolean; msgType: string }[] = []
  let replySeq = 0

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the LarkRestClient methods exercised by LarkBridge.
  const client = {
    addReaction: vi.fn(async () => ({ reactionId: 'rx_1' })),
    replyMessage: vi.fn(
      async (input: { messageId: string; msgType: string; replyInThread?: boolean }) => {
        if (options.replyDelayMs) {
          await new Promise((r) => setTimeout(r, options.replyDelayMs))
        }
        replySeq += 1
        replyCalls.push({
          messageId: input.messageId,
          replyInThread: input.replyInThread,
          msgType: input.msgType
        })
        const threadId =
          options.replyThreadId !== undefined
            ? options.replyThreadId(input.messageId)
            : input.replyInThread
              ? `omt_${input.messageId}`
              : undefined
        return { messageId: `om_status_${replySeq}`, threadId, rootId: input.messageId }
      }
    ),
    patchCardMessage: vi.fn(async () => undefined),
    deleteMessage: vi.fn(async () => undefined),
    getMessageItems: vi.fn(
      options.getMessageItems ?? (async (): Promise<LarkListedMessage[]> => [])
    )
  } as unknown as LarkRestClient

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the seam methods LarkBridge calls.
  const seam = {
    watch: () => () => {},
    linkedChat: (key: { externalId: string }) =>
      linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
    start: vi.fn(
      async (
        _host: unknown,
        key: { externalId: string },
        _id: string,
        input: { prompt: string }
      ) => {
        linked.add(key.externalId)
        starts.push({ externalId: key.externalId, prompt: input.prompt })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      }
    ),
    send: vi.fn(
      async (_host: unknown, key: { externalId: string }, _id: string, msg: { text: string }) => {
        sends.push({ externalId: key.externalId, text: msg.text })
        return { outcome: 'accepted' as const }
      }
    )
  } as unknown as ExternalConversationSeam

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: router is not invoked by inbound dispatch tests.
  const unusedRouter = {} as LarkRouter
  const bridge = new LarkBridge({
    seam: () => seam,
    host: () => ({}),
    stateStore,
    getClient: (id) => (id === APP_ID ? client : null),
    listConnectedAppIds: () => [APP_ID],
    getBotNameForApp: () => 'Scout',
    getRouter: () => unusedRouter
  })

  const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })
  const app = makeApp()

  return { bridge, stateStore, client, starts, sends, replyCalls, bot, app }
}

describe('LarkBridge topic anchoring, root context injection, concurrency, and merge_forward', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('anchors rootMessageId to event.rootId, preserves event.threadId, injects root card context, and routes follow-ups to the same Side Chat', async () => {
    const h = makeHarness({
      replyThreadId: () => undefined, // Simulate Feishu omitting thread_id on reply; must preserve event.threadId.
      getMessageItems: async (id) => {
        if (id === 'om_webhook_root') {
          return [
            {
              messageId: 'om_webhook_root',
              msgType: 'interactive',
              senderId: 'cli_gitlab',
              senderType: 'app',
              bodyContent: JSON.stringify({
                title: 'GitLab Pipeline Failed',
                elements: [[{ tag: 'text', text: 'Job build-mac failed on main' }]]
              })
            }
          ]
        }
        return []
      }
    })

    const firstReply: LarkRoutedMessage = {
      app: h.app,
      bot: h.bot,
      event: {
        appId: APP_ID,
        messageId: 'om_user_reply_1',
        chatId: 'oc_topic_auto',
        chatType: 'group',
        rootId: 'om_webhook_root',
        threadId: 'omt_existing_topic',
        msgType: 'text',
        content: JSON.stringify({ text: '为什么报错了？' }),
        senderOpenId: 'ou_owner_ada',
        senderType: 'user',
        mentions: []
      },
      text: '为什么报错了？',
      role: 'owner',
      isGroup: true,
      teammateContext: []
    }

    await h.bridge.dispatchInbound(firstReply)

    // Root anchored to om_webhook_root (NOT om_user_reply_1) and threadId preserved as omt_existing_topic.
    expect(h.stateStore.findThread(APP_ID, { rootMessageId: 'om_webhook_root' })).toMatchObject({
      threadId: 'omt_existing_topic',
      rootMessageId: 'om_webhook_root',
      chatId: 'oc_topic_auto'
    })
    expect(h.replyCalls[0]).toEqual({
      messageId: 'om_webhook_root',
      replyInThread: true,
      msgType: 'interactive'
    })
    expect(h.starts).toHaveLength(1)
    expect(h.starts[0]?.externalId).toBe(larkConversationExternalId(APP_ID, 'omt_existing_topic'))
    expect(h.starts[0]?.prompt).toContain('[Topic root message]')
    expect(h.starts[0]?.prompt).toContain('GitLab Pipeline Failed')
    expect(h.starts[0]?.prompt).toContain('Job build-mac failed on main')
    expect(h.starts[0]?.prompt).toContain('为什么报错了？')

    // Follow-up in the same topic hits the exact same Side Chat without re-fetching root context.
    const found = h.stateStore.findThread(APP_ID, { rootMessageId: 'om_webhook_root' })!
    await h.bridge.dispatchInbound({
      ...firstReply,
      event: {
        ...firstReply.event,
        messageId: 'om_user_reply_2',
        content: JSON.stringify({ text: '帮我看下修复方案' })
      },
      text: '帮我看下修复方案',
      existingThreadId: found.threadId,
      existingRootMessageId: found.rootMessageId
    })
    expect(h.starts).toHaveLength(1)
    expect(h.sends).toEqual([
      {
        externalId: larkConversationExternalId(APP_ID, 'omt_existing_topic'),
        text: '帮我看下修复方案'
      }
    ])
    h.stateStore.close()
  })

  it('degrades gracefully when fetching topic root context fails and still delivers user message', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const h = makeHarness({
      getMessageItems: async () => {
        throw new Error('HTTP 403 missing permission')
      }
    })
    await h.bridge.dispatchInbound({
      app: h.app,
      bot: h.bot,
      event: {
        appId: APP_ID,
        messageId: 'om_reply_failroot',
        chatId: 'oc_topic_auto',
        chatType: 'group',
        rootId: 'om_deleted_root',
        threadId: 'omt_deleted_root',
        msgType: 'text',
        content: JSON.stringify({ text: 'still answer me' }),
        senderOpenId: 'ou_owner_ada',
        senderType: 'user',
        mentions: []
      },
      text: 'still answer me',
      role: 'owner',
      isGroup: true,
      teammateContext: []
    })
    expect(warn).toHaveBeenCalled()
    expect(h.starts).toHaveLength(1)
    expect(h.starts[0]?.prompt).toBe('still answer me')
    expect(h.stateStore.findThread(APP_ID, { rootMessageId: 'om_deleted_root' })).not.toBeNull()
    h.stateStore.close()
  })

  it('prevents duplicate Side Chat creation when two messages arrive concurrently in the same topic', async () => {
    const h = makeHarness({
      replyDelayMs: 30,
      getMessageItems: async () => [
        {
          messageId: 'om_race_root',
          msgType: 'text',
          bodyContent: JSON.stringify({ text: 'Race root post' })
        }
      ]
    })
    const makeReply = (messageId: string, text: string): LarkRoutedMessage => ({
      app: h.app,
      bot: h.bot,
      event: {
        appId: APP_ID,
        messageId,
        chatId: 'oc_topic_auto',
        chatType: 'group',
        rootId: 'om_race_root',
        threadId: 'omt_race_topic',
        msgType: 'text',
        content: JSON.stringify({ text }),
        senderOpenId: 'ou_owner_ada',
        senderType: 'user',
        mentions: []
      },
      text,
      role: 'owner',
      isGroup: true,
      teammateContext: []
    })

    // Fire two concurrent dispatches before stateStore knows about the topic.
    await Promise.all([
      h.bridge.dispatchInbound(makeReply('om_r1', 'first question')),
      h.bridge.dispatchInbound(makeReply('om_r2', 'second question'))
    ])

    // Exactly ONE Side Chat started, and the second message routed via seam.send into the same conversation.
    expect(h.starts).toHaveLength(1)
    expect(h.sends).toHaveLength(1)
    expect(h.sends[0]?.externalId).toBe(h.starts[0]?.externalId)
    expect(h.starts[0]?.prompt).toContain('Race root post')
    expect(h.starts[0]?.prompt).toContain('first question')
    expect(h.sends[0]?.text).toBe('second question')
    h.stateStore.close()
  })

  it('expands inbound merge_forward message via REST API before sending to agent', async () => {
    const h = makeHarness({
      getMessageItems: async (id) => {
        if (id === 'om_mf_inbound') {
          return [
            {
              messageId: 'om_mf_inbound',
              msgType: 'merge_forward',
              bodyContent: 'Merged and Forwarded Message'
            },
            {
              messageId: 'om_mf_sub_1',
              upperMessageId: 'om_mf_inbound',
              msgType: 'text',
              createTime: '1700000001000',
              senderId: 'ou_alice',
              senderType: 'user',
              bodyContent: JSON.stringify({ text: 'Customer hit 502 on /v1/chat' })
            }
          ]
        }
        return []
      }
    })

    await h.bridge.dispatchInbound({
      app: h.app,
      bot: h.bot,
      event: {
        appId: APP_ID,
        messageId: 'om_mf_inbound',
        chatId: 'oc_topic_auto',
        chatType: 'group',
        msgType: 'merge_forward',
        content: 'Merged and Forwarded Message',
        senderOpenId: 'ou_owner_ada',
        senderType: 'user',
        mentions: []
      },
      text: '[Merged and forwarded messages]',
      role: 'owner',
      isGroup: true,
      teammateContext: []
    })

    expect(h.starts).toHaveLength(1)
    expect(h.starts[0]?.prompt).toContain('[Merged and forwarded messages]')
    expect(h.starts[0]?.prompt).toContain('Customer hit 502 on /v1/chat')
    h.stateStore.close()
  })
})
