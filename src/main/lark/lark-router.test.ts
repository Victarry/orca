import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { LarkAppCredential } from './lark-credential-store'
import {
  DEFAULT_PAIRING_CODE_TTL_MS,
  larkConversationExternalId,
  LarkRouter,
  type LarkRoutedMessage
} from './lark-router'
import { LarkStateStore } from './lark-state-store'

const APP_A = 'cli_a1b2c3d4e5f60001'
const APP_B = 'cli_a1b2c3d4e5f60002'

function makeApp(overrides: Partial<LarkAppCredential>): LarkAppCredential {
  return {
    appId: APP_A,
    appSecret: 'sec_test',
    region: 'feishu',
    botId: 'bot-scout',
    ownerOpenId: 'ou_owner_ada',
    botOpenId: 'ou_bot_scout',
    botName: 'Scout',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

describe('LarkRouter', () => {
  const stores: LarkStateStore[] = []

  afterEach(() => {
    for (const store of stores.splice(0)) {
      store.close()
    }
  })

  function setup(
    apps: LarkAppCredential[],
    botOverrides?: {
      members?: { id: string; name: string; source: 'lark'; workspaceId?: string }[]
    }
  ) {
    const stateStore = new LarkStateStore(':memory:')
    stores.push(stateStore)
    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      members: botOverrides?.members ?? [
        { id: 'ou_member_sam', name: 'Sam', source: 'lark', workspaceId: APP_A }
      ]
    })
    const routed: LarkRoutedMessage[] = []
    const notices: { appId: string; sender: string; text: string }[] = []
    const paired: { appId: string; ownerOpenId: string }[] = []
    const stops: { appId: string; externalId: string }[] = []
    let nowMs = 1_700_000_000_000

    const router = new LarkRouter({
      stateStore,
      getApp: (id) => apps.find((a) => a.appId === id) ?? null,
      getBot: (id) => (id === bot.id ? bot : null),
      onAuthorizedMessage: async (msg) => void routed.push(msg),
      sendNotice: async (app, ev, text) =>
        void notices.push({ appId: app.appId, sender: ev.senderOpenId, text }),
      onOwnerPaired: async (app, ownerOpenId) =>
        void paired.push({ appId: app.appId, ownerOpenId }),
      onStopRequested: async (appId, externalId) => {
        stops.push({ appId, externalId })
        return true
      },
      now: () => nowMs
    })
    return {
      router,
      stateStore,
      routed,
      notices,
      paired,
      stops,
      advanceMs: (ms: number) => {
        nowMs += ms
      }
    }
  }

  it('scopes invited members strictly to their workspaceId appId (app-A member rejected on app-B)', async () => {
    const { router, routed, notices } = setup([
      makeApp({ appId: APP_A, botOpenId: 'ou_bot_a' }),
      makeApp({ appId: APP_B, botOpenId: 'ou_bot_b' })
    ])

    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_a',
      chatId: 'oc_dm_a',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'allowed on A' }),
      senderOpenId: 'ou_member_sam',
      senderType: 'user',
      mentions: []
    })
    await router.handleMessage({
      appId: APP_B,
      messageId: 'om_b',
      chatId: 'oc_dm_b',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'blocked on B' }),
      senderOpenId: 'ou_member_sam',
      senderType: 'user',
      mentions: []
    })

    expect(routed).toHaveLength(1)
    expect(routed[0]?.app.appId).toBe(APP_A)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ appId: APP_B, sender: 'ou_member_sam' })
  })

  it('tells authorized DM senders that unsupported sticker messages are unreadable and routes supported attachments', async () => {
    const { router, routed, notices } = setup([makeApp({ appId: APP_A })])
    const stickerDm = (messageId: string, senderOpenId: string) => ({
      appId: APP_A,
      messageId,
      chatId: `oc_dm_${senderOpenId}`,
      chatType: 'p2p',
      msgType: 'sticker',
      content: JSON.stringify({ file_key: 'file_v2_sticker' }),
      senderOpenId,
      senderType: 'user',
      mentions: []
    })

    await router.handleMessage(stickerDm('om_stk_1', 'ou_member_sam'))
    await router.handleMessage(stickerDm('om_stk_2', 'ou_member_sam'))
    await router.handleMessage(stickerDm('om_stk_3', 'ou_stranger'))

    expect(routed).toHaveLength(0)
    expect(notices).toEqual([
      {
        appId: APP_A,
        sender: 'ou_member_sam',
        text: "I can't read attachments here. Please paste the text."
      },
      {
        appId: APP_A,
        sender: 'ou_stranger',
        text: 'Only the owner or invited people can ask Scout.'
      }
    ])

    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_img_1',
      chatId: 'oc_dm_ou_member_sam',
      chatType: 'p2p',
      msgType: 'image',
      content: JSON.stringify({ image_key: 'img_v3_fixture' }),
      senderOpenId: 'ou_member_sam',
      senderType: 'user',
      mentions: []
    })
    expect(routed).toHaveLength(1)
    expect(routed[0]?.attachments).toEqual([
      { kind: 'image', fileKey: 'img_v3_fixture', resourceType: 'image' }
    ])
  })

  it('ignores unmentioned top-level group messages even from the owner', async () => {
    const { router, routed } = setup([makeApp({ appId: APP_A })])

    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_top_chatter',
      chatId: 'oc_grp',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'lunch at noon?' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })

    expect(routed).toHaveLength(0)
  })

  it('caps owner pairing attempts (5 per sender, 10 per code) and refuses to replace an existing owner', async () => {
    // 1) Existing owner cannot be replaced through pairing.
    const withOwner = setup([makeApp({ appId: APP_A, ownerOpenId: 'ou_owner_ada' })])
    withOwner.router.setPairingCode(APP_A, '123456')
    await withOwner.router.handleMessage({
      appId: APP_A,
      messageId: 'om_hijack',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 123456' }),
      senderOpenId: 'ou_attacker',
      senderType: 'user',
      mentions: []
    })
    expect(withOwner.paired).toHaveLength(0)

    // 2) Per-sender cap: 5 wrong guesses lock out that sender even when they later send the right code.
    const perSender = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    perSender.router.setPairingCode(APP_A, '654321')
    for (let i = 0; i < 5; i += 1) {
      await perSender.router.handleMessage({
        appId: APP_A,
        messageId: `om_wrong_${i}`,
        chatId: 'oc_dm',
        chatType: 'p2p',
        msgType: 'text',
        content: JSON.stringify({ text: `pair 00000${i}` }),
        senderOpenId: 'ou_guesser',
        senderType: 'user',
        mentions: []
      })
    }
    await perSender.router.handleMessage({
      appId: APP_A,
      messageId: 'om_right_too_late',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 654321' }),
      senderOpenId: 'ou_guesser',
      senderType: 'user',
      mentions: []
    })
    expect(perSender.paired).toHaveLength(0)

    // 3) Per-code cap: 10 wrong guesses across multiple senders void the code for everyone.
    const perCode = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    perCode.router.setPairingCode(APP_A, '987654')
    for (let i = 0; i < 10; i += 1) {
      await perCode.router.handleMessage({
        appId: APP_A,
        messageId: `om_multi_${i}`,
        chatId: 'oc_dm',
        chatType: 'p2p',
        msgType: 'text',
        content: JSON.stringify({ text: 'pair 111111' }),
        senderOpenId: `ou_guesser_${Math.floor(i / 4)}`,
        senderType: 'user',
        mentions: []
      })
    }
    await perCode.router.handleMessage({
      appId: APP_A,
      messageId: 'om_real_owner',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 987654' }),
      senderOpenId: 'ou_real_owner',
      senderType: 'user',
      mentions: []
    })
    expect(perCode.paired).toHaveLength(0)

    // 4) Valid pairing succeeds when no owner is set and within limits.
    const valid = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    valid.router.setPairingCode(APP_A, '445566')
    await valid.router.handleMessage({
      appId: APP_A,
      messageId: 'om_ok',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'pair 445566' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })
    expect(valid.paired).toEqual([{ appId: APP_A, ownerOpenId: 'ou_owner_ada' }])

    // 5) Only the shown `pair <code>` command pairs: a bare code is an ordinary message.
    const bare = setup([makeApp({ appId: APP_A, ownerOpenId: undefined })])
    bare.router.setPairingCode(APP_A, '778899')
    await bare.router.handleMessage({
      appId: APP_A,
      messageId: 'om_ok_bare',
      chatId: 'oc_dm',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: '778899' }),
      senderOpenId: 'ou_owner_maya',
      senderType: 'user',
      mentions: []
    })
    expect(bare.paired).toEqual([])
    expect(bare.router.getActivePairingCode(APP_A)).toBe('778899')

    // 6) Active pairing code stays valid up to DEFAULT_PAIRING_CODE_TTL_MS (1h) and expires past it.
    let clock = 1_700_000_000_000
    const expiring = new LarkRouter({
      stateStore: new LarkStateStore(':memory:'),
      getApp: () => makeApp({ appId: APP_A, ownerOpenId: undefined }),
      getBot: () => makeTestBot({ id: 'bot-scout', name: 'Scout' }),
      onAuthorizedMessage: async () => undefined,
      sendNotice: async () => undefined,
      now: () => clock
    })
    expiring.setPairingCode(APP_A, '112233')
    clock += DEFAULT_PAIRING_CODE_TTL_MS - 1_000
    expect(expiring.getActivePairingCode(APP_A)).toBe('112233')
    clock += 2_000
    expect(expiring.getActivePairingCode(APP_A)).toBeUndefined()
  })

  it('rejects Stop card clicks whose externalId belongs to a different app', async () => {
    const { router, stops } = setup([makeApp({ appId: APP_A }), makeApp({ appId: APP_B })])
    const crossApp = await router.handleCardAction({
      appId: APP_B,
      operatorOpenId: 'ou_owner_ada',
      openMessageId: 'om_status',
      openChatId: 'oc_1',
      actionValue: { action: 'stop', externalId: larkConversationExternalId(APP_A, 'oc_1') }
    })
    expect(crossApp).toEqual({
      toast: { type: 'warning', content: 'This stop button does not belong to this bot.' }
    })
    expect(stops).toHaveLength(0)

    const sameApp = await router.handleCardAction({
      appId: APP_A,
      operatorOpenId: 'ou_owner_ada',
      openMessageId: 'om_status',
      openChatId: 'oc_1',
      actionValue: { action: 'stop', externalId: larkConversationExternalId(APP_A, 'oc_1') }
    })
    expect(sameApp).toEqual({ toast: { type: 'info', content: 'Stopping…' } })
    expect(stops).toEqual([{ appId: APP_A, externalId: larkConversationExternalId(APP_A, 'oc_1') }])
    vi.restoreAllMocks()
  })

  it('routes unmentioned top-level group messages for authorized users in autoReplyChatIds while blocking outsiders, non-user bots, and non-listed groups', async () => {
    const { router, stateStore, routed, notices } = setup([
      makeApp({ appId: APP_A, autoReplyChatIds: ['oc_topic_auto'] })
    ])

    // 1) Owner text, post, image, interactive, and merge_forward in autoReply group route immediately without @Bot.
    const ownerMessages = [
      { msgType: 'text', content: JSON.stringify({ text: 'check production' }) },
      {
        msgType: 'post',
        content: JSON.stringify({ title: 'Report', content: [[{ tag: 'text', text: 'see logs' }]] })
      },
      { msgType: 'image', content: JSON.stringify({ image_key: 'img_v3_auto' }) },
      {
        msgType: 'interactive',
        content: JSON.stringify({
          title: 'Alert',
          elements: [[{ tag: 'text', text: 'disk full' }]]
        })
      },
      { msgType: 'merge_forward', content: 'Merged and Forwarded Message' }
    ]
    for (let i = 0; i < ownerMessages.length; i += 1) {
      await router.handleMessage({
        appId: APP_A,
        messageId: `om_auto_${i}`,
        chatId: 'oc_topic_auto',
        chatType: 'group',
        msgType: ownerMessages[i]!.msgType,
        content: ownerMessages[i]!.content,
        senderOpenId: 'ou_owner_ada',
        senderType: 'user',
        mentions: []
      })
    }
    expect(routed).toHaveLength(5)
    expect(routed.map((r) => r.event.messageId)).toEqual([
      'om_auto_0',
      'om_auto_1',
      'om_auto_2',
      'om_auto_3',
      'om_auto_4'
    ])
    expect(routed[0]?.isGroup).toBe(true)
    expect(routed[0]?.existingThreadId).toBeUndefined()

    // 2) Invited member in autoReply group also routes without @Bot.
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_member_auto',
      chatId: 'oc_topic_auto',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'member question' }),
      senderOpenId: 'ou_member_sam',
      senderType: 'user',
      mentions: []
    })
    expect(routed).toHaveLength(6)
    expect(routed[5]?.role).toBe('member')

    // 3) Unauthorized outsider in autoReply group without @Bot is silently ignored (no side chat, no notice spam).
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_outsider_auto',
      chatId: 'oc_topic_auto',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'random chatter' }),
      senderOpenId: 'ou_stranger',
      senderType: 'user',
      mentions: []
    })
    expect(routed).toHaveLength(6)
    expect(notices).toHaveLength(0)

    // 4) Non-user sender (webhook/bot) and self botOpenId in autoReply group are strictly blocked.
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_webhook_card',
      chatId: 'oc_topic_auto',
      chatType: 'group',
      msgType: 'interactive',
      content: JSON.stringify({
        title: 'CI Failed',
        elements: [[{ tag: 'text', text: 'job #4' }]]
      }),
      senderOpenId: 'cli_other_webhook',
      senderType: 'app',
      mentions: []
    })
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_self_echo',
      chatId: 'oc_topic_auto',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'self echo' }),
      senderOpenId: 'ou_bot_scout',
      senderType: 'user',
      mentions: []
    })
    expect(routed).toHaveLength(6)

    // 5) Non-listed ordinary group still requires @Bot for top-level messages.
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_normal_grp_unmentioned',
      chatId: 'oc_normal_grp',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'ignored without mention' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })
    expect(routed).toHaveLength(6)

    // 6) Existing thread in ordinary group still allows mention-free follow-up.
    stateStore.upsertThread({
      appId: APP_A,
      threadId: 'omt_normal_1',
      rootMessageId: 'om_root_normal',
      chatId: 'oc_normal_grp',
      botId: 'bot-scout'
    })
    await router.handleMessage({
      appId: APP_A,
      messageId: 'om_normal_followup',
      chatId: 'oc_normal_grp',
      chatType: 'group',
      threadId: 'omt_normal_1',
      rootId: 'om_root_normal',
      msgType: 'text',
      content: JSON.stringify({ text: 'follow up without mention' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })
    expect(routed).toHaveLength(7)
    expect(routed[6]?.existingThreadId).toBe('omt_normal_1')
  })
})
