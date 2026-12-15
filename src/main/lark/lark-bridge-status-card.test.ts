import { describe, expect, it, vi } from 'vitest'
import type {
  JournalConnectorReplyOutcome,
  JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { LarkBridge } from './lark-bridge'
import { LarkApiError } from './lark-http-transport'
import { larkConversationExternalId } from './lark-message-text'
import { larkReplyAccount } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage, LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'
import { LarkStatusCardHandoffStore } from './lark-status-card-handoff'

const APP = 'cli_a1b2c3d4e5f60001'

type PatchedRecord = { messageId: string; card: Record<string, unknown> }
type SentRecord = {
  receiveId: string
  msgType: string
  content: Record<string, unknown>
  uuid?: string
}
type ReplyRecord = {
  messageId: string
  msgType: string
  content: string | Record<string, unknown>
  replyInThread?: boolean
  uuid?: string
}

function fakeClient(opts: { failPatch?: () => Error | null } = {}) {
  let n = 0
  const deleted: string[] = []
  const patched: PatchedRecord[] = []
  const sentMessages: SentRecord[] = []
  const replies: ReplyRecord[] = []
  const uploads: { fileName: string; bytes: Buffer }[] = []
  const client = {
    addReaction: vi.fn(async () => ({ reactionId: 'r' })),
    sendMessage: vi.fn(async (input: SentRecord) => {
      sentMessages.push(input)
      n += 1
      return { messageId: `om_card_${n}` }
    }),
    replyMessage: vi.fn(async (input: ReplyRecord) => {
      replies.push(input)
      n += 1
      return {
        messageId: `om_reply_${n}`,
        threadId: input.replyInThread ? `omt_${input.messageId}` : undefined
      }
    }),
    deleteMessage: vi.fn(async (id: string) => {
      deleted.push(id)
    }),
    patchCardMessage: vi.fn(async (messageId: string, card: Record<string, unknown>) => {
      const err = opts.failPatch?.()
      if (err) {
        throw err
      }
      patched.push({ messageId, card })
    }),
    uploadFile: vi.fn(async (input: { fileName: string; bytes: Buffer }) => {
      uploads.push(input)
      return { fileKey: `fk_${uploads.length}` }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only client methods invoked by LarkBridge.
  return {
    client: client as unknown as LarkRestClient,
    deleted,
    patched,
    sentMessages,
    replies,
    uploads,
    raw: client
  }
}

function outboxRow(
  deliveryId: string,
  externalId: string,
  options: {
    outcome?: JournalConnectorReplyOutcome
    prose?: string
    answerDeliveryId?: string
    tookMs?: number
  } = {}
): JournalConnectorReplyRow {
  return {
    account: larkReplyAccount(APP),
    deliveryId,
    conversation: { source: 'lark', externalId },
    sessionId: 's1',
    epoch: 'e1',
    messageId: deliveryId,
    queued: false,
    fill: {
      outcome: options.outcome ?? 'answered',
      ...(options.prose !== undefined ? { prose: options.prose } : {}),
      answerDeliveryId: options.answerDeliveryId ?? deliveryId,
      ...(options.tookMs !== undefined ? { tookMs: options.tookMs } : {}),
      filledAt: 1
    }
  }
}

function memoryJournal(owed: JournalConnectorReplyRow[]) {
  const sent = new Set<string>()
  const journal: ConnectorReplyJournal = {
    read: async () => [],
    readOwed: async (_account, after, limit) =>
      owed
        .filter((row) => !sent.has(row.deliveryId))
        .filter((row) => after === null || row.deliveryId > after)
        .slice(0, limit),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      keys.forEach((key) => sent.add(key.deliveryId))
    }
  }
  return { journal, sent }
}

function setup(
  options: {
    sendOutcome?: () => Promise<{ outcome: string; inTurn?: boolean }>
    startOutcome?: () => Promise<{ outcome: string; inTurn?: boolean }>
    failPatch?: () => Error | null
    patchThrottleMs?: number
  } = {}
) {
  const fc = fakeClient({ failPatch: options.failPatch })
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Set<string>()
  let nowMs = 1_700_000_000_000
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only seam methods LarkBridge calls.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: (key: { externalId: string }) =>
      linked.has(key.externalId) ? { sessionId: 's1' } : null,
    start: async (_h: unknown, key: { externalId: string }) => {
      const initial = options.startOutcome ? await options.startOutcome() : { outcome: 'accepted' }
      if (initial.outcome === 'accepted') {
        linked.add(key.externalId)
      }
      return { initial }
    },
    send: async () => (options.sendOutcome ? await options.sendOutcome() : { outcome: 'accepted' })
  } as unknown as ExternalConversationSeam
  const store = new LarkStateStore(':memory:')
  const owed: JournalConnectorReplyRow[] = []
  const { journal, sent } = memoryJournal(owed)
  const bridge = new LarkBridge({
    seam: () => seam,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests never read the host.
    host: () => ({}) as never,
    stateStore: store,
    getClient: () => fc.client,
    listConnectedAppIds: () => [APP],
    getBotNameForApp: () => 'Scout',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bridge only calls registerPendingPrompt here.
    getRouter: () => ({ registerPendingPrompt: () => {} }) as unknown as LarkRouter,
    replyJournal: () => journal,
    now: () => nowMs,
    patchThrottleMs: options.patchThrottleMs ?? 0,
    patchRetryBaseMs: 0
  })
  const bot = makeTestBot({ id: 'bot-1', name: 'Scout' })
  const routedDm = (messageId: string, chatId = 'oc_dm'): LarkRoutedMessage =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only the fields set here.
    ({
      app: { appId: APP },
      bot,
      event: {
        appId: APP,
        messageId,
        chatId,
        chatType: 'p2p',
        msgType: 'text',
        content: '',
        senderOpenId: 'ou_owner',
        senderType: 'user',
        mentions: []
      },
      text: messageId,
      role: 'owner',
      isGroup: false,
      teammateContext: []
    }) as unknown as LarkRoutedMessage

  const routedGroup = (
    messageId: string,
    opts: { chatId?: string; rootId?: string; threadId?: string } = {}
  ): LarkRoutedMessage =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only the fields set here.
    ({
      app: { appId: APP },
      bot,
      event: {
        appId: APP,
        messageId,
        chatId: opts.chatId ?? 'oc_grp',
        chatType: 'group',
        rootId: opts.rootId,
        threadId: opts.threadId,
        msgType: 'text',
        content: '',
        senderOpenId: 'ou_owner',
        senderType: 'user',
        mentions: []
      },
      text: messageId,
      role: 'owner',
      isGroup: true,
      existingThreadId: opts.threadId,
      existingRootMessageId: opts.rootId,
      teammateContext: []
    }) as unknown as LarkRoutedMessage

  const emit = (event: Record<string, unknown>) => {
    for (const listener of listeners) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: focused test event fixture.
      listener(event as never)
    }
  }
  const advanceNow = (ms: number) => {
    nowMs += ms
  }
  const close = () => {
    bridge.stopWatching()
    store.close()
  }
  return { ...fc, bridge, routedDm, routedGroup, owed, sent, emit, advanceNow, close }
}

const cardText = (card: Record<string, unknown>): string => JSON.stringify(card)

describe('LarkBridge in-place status card PATCH', () => {
  it('patches DM and group topic status cards in place with zero deleteMessage and no extra messages', async () => {
    const h = setup()
    try {
      // 1) DM direct turn-ended reply patches om_card_1 in place.
      await h.bridge.dispatchInbound(h.routedDm('om_dm_1', 'oc_dm_direct'))
      expect(h.sentMessages).toHaveLength(1)
      h.advanceNow(3_000)
      h.emit({
        kind: 'turn-ended',
        conversation: {
          source: 'lark',
          externalId: larkConversationExternalId(APP, 'oc_dm_direct')
        },
        lastAssistantMessage: 'Direct DM answer'
      })
      await vi.waitFor(() => expect(h.patched).toHaveLength(1))
      expect(h.patched[0]?.messageId).toBe('om_card_1')
      expect(cardText(h.patched[0]!.card)).toContain('Direct DM answer')
      expect(h.sentMessages).toHaveLength(1) // only initial Thinking card
      expect(h.deleted).toHaveLength(0)

      // 2) Group topic reply via stateOnly + drainer patches the thread status card in place.
      await h.bridge.dispatchInbound(h.routedGroup('om_topic_root'))
      expect(h.replies).toHaveLength(1) // initial reply_in_thread status card
      const topicExternalId = larkConversationExternalId(APP, 'omt_om_topic_root')
      const topicCardId = 'om_reply_2'
      h.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: topicExternalId },
        stateOnly: true
      })
      h.owed.push(
        outboxRow('om_topic_root', topicExternalId, { prose: 'Topic thread answer', tookMs: 4_000 })
      )
      await h.bridge.drainReplies(APP)

      const finalTopicPatch = h.patched.findLast((p) => p.messageId === topicCardId)
      expect(cardText(finalTopicPatch!.card)).toContain('Topic thread answer')
      expect(h.replies).toHaveLength(1) // no extra replyMessage
      expect(h.deleted).toHaveLength(0)
    } finally {
      h.close()
    }
  })

  it('hands off stateOnly card to drainer, opens a fresh card for Turn 2, and blocks late turn-progress from overwriting Turn 1', async () => {
    const h = setup()
    try {
      const dmExt = larkConversationExternalId(APP, 'oc_dm')
      await h.bridge.dispatchInbound(h.routedDm('om_msg_1')) // om_card_1

      // Turn 1 ends stateOnly -> hands off om_card_1, immediately releases active slot.
      h.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: dmExt },
        stateOnly: true
      })
      expect(h.bridge.pendingStatusCardHandoffCount()).toBe(1)

      // Late activity after Turn 1 ended (before Turn 2) is ignored and never patches om_card_1.
      h.advanceNow(5_000)
      h.emit({
        kind: 'activity',
        conversation: { source: 'lark', externalId: dmExt },
        text: 'Late progress'
      })
      expect(h.patched).toHaveLength(0)

      // Turn 2 starts BEFORE Turn 1 drains -> gets brand-new om_card_2, never reusing om_card_1.
      await h.bridge.dispatchInbound(h.routedDm('om_msg_2')) // om_card_2
      expect(h.sentMessages).toHaveLength(2)

      // Turn 1 drains -> patches om_card_1 in place; Turn 2's om_card_2 stays untouched.
      h.owed.push(outboxRow('om_msg_1', dmExt, { prose: 'Turn 1 final answer', tookMs: 2_000 }))
      await h.bridge.drainReplies(APP)
      expect(h.sent.has('om_msg_1')).toBe(true)
      expect(h.patched).toHaveLength(1)
      expect(h.patched[0]?.messageId).toBe('om_card_1')
      expect(cardText(h.patched[0]!.card)).toContain('Turn 1 final answer')
      expect(h.bridge.pendingStatusCardHandoffCount()).toBe(0)

      // Activity while Turn 2 is running patches ONLY om_card_2, never om_card_1.
      h.advanceNow(5_000)
      h.emit({
        kind: 'activity',
        conversation: { source: 'lark', externalId: dmExt },
        text: 'Running tool…'
      })
      await vi.waitFor(() => expect(h.patched).toHaveLength(2))
      expect(h.patched[1]?.messageId).toBe('om_card_2')
      expect(cardText(h.patched[1]!.card)).toContain('Running tool…')

      // Turn 2 ends & drains -> patches om_card_2 in place.
      h.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: dmExt },
        stateOnly: true
      })
      h.owed.push(outboxRow('om_msg_2', dmExt, { prose: 'Turn 2 final answer', tookMs: 3_000 }))
      await h.bridge.drainReplies(APP)
      expect(h.patched).toHaveLength(3)
      expect(h.patched[2]?.messageId).toBe('om_card_2')
      expect(cardText(h.patched[2]!.card)).toContain('Turn 2 final answer')
      expect(h.deleted).toHaveLength(0)
    } finally {
      h.close()
    }
  })

  it('serializes final answer PATCH after any in-flight activity PATCH and suppresses late progress on early drain', async () => {
    const progressStarted = Promise.withResolvers<void>()
    const progressGate = Promise.withResolvers<void>()
    let gateFirst = true
    const h = setup()
    const patchOrder: string[] = []
    h.raw.patchCardMessage.mockImplementation(
      async (messageId: string, card: Record<string, unknown>) => {
        const serialized = JSON.stringify(card)
        if (gateFirst && serialized.includes('Slow tool')) {
          gateFirst = false
          progressStarted.resolve()
          await progressGate.promise
        }
        patchOrder.push(serialized.includes('Slow tool') ? 'progress' : 'final')
        h.patched.push({ messageId, card })
      }
    )
    try {
      const dmExt = larkConversationExternalId(APP, 'oc_race')
      await h.bridge.dispatchInbound(h.routedDm('om_race_1', 'oc_race'))

      // Start an in-flight activity PATCH, then immediately end turn and start draining.
      h.emit({
        kind: 'activity',
        conversation: { source: 'lark', externalId: dmExt },
        text: 'Slow tool…'
      })
      await progressStarted.promise

      h.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: dmExt },
        stateOnly: true
      })
      h.owed.push(outboxRow('om_race_1', dmExt, { prose: 'Final serialized answer' }))
      const drainPromise = h.bridge.drainReplies(APP)

      // Final PATCH must wait for the in-flight progress PATCH before executing.
      await Promise.resolve()
      expect(patchOrder).toEqual([])
      progressGate.resolve()
      await drainPromise
      expect(patchOrder).toEqual(['progress', 'final'])
      expect(h.deleted).toHaveLength(0)
    } finally {
      h.close()
    }
  })

  it('handles queued concurrent turns and inTurn merges with zero deleteMessage', async () => {
    // 1) Separate queued Turn 2 behind running Turn 1: each keeps its own card; zero deleteMessage.
    const h1 = setup({ sendOutcome: async () => ({ outcome: 'accepted' }) })
    try {
      const dmExt = larkConversationExternalId(APP, 'oc_dm')
      await h1.bridge.dispatchInbound(h1.routedDm('om_q1')) // om_card_1
      await h1.bridge.dispatchInbound(h1.routedDm('om_q2')) // om_card_2
      expect(h1.deleted).toHaveLength(0)

      h1.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: dmExt },
        stateOnly: true
      })
      h1.owed.push(outboxRow('om_q1', dmExt, { prose: 'Queued answer 1' }))
      await h1.bridge.drainReplies(APP)
      expect(h1.patched).toHaveLength(1)
      expect(h1.patched[0]?.messageId).toBe('om_card_1')
      // Turn 2's card om_card_2 is still live and untouched.
      expect(h1.patched.some((p) => p.messageId === 'om_card_2')).toBe(false)
      expect(h1.deleted).toHaveLength(0)
    } finally {
      h1.close()
    }

    // 2) inTurn: true merges into Turn 1 reusing om_card_1 (no duplicate Thinking card) and patches in place on drain.
    const h2 = setup({ sendOutcome: async () => ({ outcome: 'accepted', inTurn: true }) })
    try {
      const dmExt = larkConversationExternalId(APP, 'oc_dm')
      await h2.bridge.dispatchInbound(h2.routedDm('om_m1')) // om_card_1
      await h2.bridge.dispatchInbound(h2.routedDm('om_m2')) // merged into Turn 1
      expect(h2.sentMessages).toHaveLength(1) // no second Thinking card
      expect(h2.deleted).toHaveLength(0)

      h2.owed.push(outboxRow('om_m2', dmExt, { prose: 'Combined answer' }))
      await h2.bridge.drainReplies(APP)
      const finalPatch = h2.patched.at(-1)
      expect(finalPatch?.messageId).toBe('om_card_1')
      expect(cardText(finalPatch!.card)).toContain('Combined answer')
      expect(h2.deleted).toHaveLength(0)
    } finally {
      h2.close()
    }
  })

  it('patches >24 KiB reply into summaryCard in place and attaches reply.md with zero deleteMessage', async () => {
    const h = setup()
    try {
      const dmExt = larkConversationExternalId(APP, 'oc_dm_long')
      await h.bridge.dispatchInbound(h.routedDm('om_long', 'oc_dm_long'))
      expect(h.sentMessages).toHaveLength(1) // initial Thinking card om_card_1

      h.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: dmExt },
        stateOnly: true
      })
      h.owed.push(outboxRow('om_long', dmExt, { prose: 'Z'.repeat(26_000), tookMs: 5_000 }))
      await h.bridge.drainReplies(APP)

      expect(h.uploads).toHaveLength(1)
      expect(h.uploads[0]?.fileName).toBe('reply.md')
      expect(h.patched).toHaveLength(1)
      expect(h.patched[0]?.messageId).toBe('om_card_1')
      expect(cardText(h.patched[0]!.card)).toContain('reply.md')
      // Only 1 additional sendMessage for the file attachment (never a second interactive card).
      expect(h.sentMessages).toHaveLength(2)
      expect(h.sentMessages[1]?.msgType).toBe('file')
      expect(h.deleted).toHaveLength(0)
    } finally {
      h.close()
    }
  })

  it('degrades gracefully to new card on permanent patch error or after restart with empty handoff memory', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const h = setup({
      failPatch: () =>
        new LarkApiError({
          httpStatus: 400,
          code: 230072,
          apiMessage: 'card_expired',
          path: '/open-apis/im/v1/messages/om_card_1'
        })
    })
    try {
      const dmExt = larkConversationExternalId(APP, 'oc_dm_fb')
      await h.bridge.dispatchInbound(h.routedDm('om_fb_1', 'oc_dm_fb'))
      h.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: dmExt },
        stateOnly: true
      })
      h.owed.push(outboxRow('om_fb_1', dmExt, { prose: 'Recovered via fallback card' }))
      await h.bridge.drainReplies(APP)

      expect(h.sent.has('om_fb_1')).toBe(true)
      expect(h.sentMessages).toHaveLength(2) // Thinking card + fallback answer card
      expect(h.sentMessages[1]?.uuid).toBe('om_fb_1')
      expect(cardText(h.sentMessages[1]!.content)).toContain('Recovered via fallback card')
      expect(h.deleted).toHaveLength(0)

      // Restart case: outbox row has no in-memory statusMessageId -> sends new card cleanly.
      h.owed.push(outboxRow('om_after_restart', dmExt, { prose: 'Delivered after restart' }))
      await h.bridge.drainReplies(APP)
      expect(h.sent.has('om_after_restart')).toBe(true)
      expect(h.sentMessages).toHaveLength(3)
      expect(h.sentMessages[2]?.uuid).toBe('om_after_restart')
      expect(h.deleted).toHaveLength(0)
    } finally {
      h.close()
      warnSpy.mockRestore()
    }
  })

  it('patches terminal status in place for quiet, NO_REPLY, stop_covered, and releaseTurnSlot failures with zero deleteMessage', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    // 1) quiet, stop_covered, direct NO_REPLY -> terminal Done./Stopped. PATCH, 0 deleteMessage, 0 extra sends.
    const h = setup()
    try {
      const quietExt = larkConversationExternalId(APP, 'oc_quiet')
      await h.bridge.dispatchInbound(h.routedDm('om_quiet', 'oc_quiet'))
      h.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: quietExt },
        stateOnly: true
      })
      h.owed.push(outboxRow('om_quiet', quietExt, { outcome: 'quiet', tookMs: 2_000 }))
      await h.bridge.drainReplies(APP)
      expect(cardText(h.patched.at(-1)!.card)).toContain('Done.')

      const stopExt = larkConversationExternalId(APP, 'oc_stop')
      await h.bridge.dispatchInbound(h.routedDm('om_stop', 'oc_stop'))
      h.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: stopExt },
        stateOnly: true
      })
      h.owed.push(outboxRow('om_stop', stopExt, { outcome: 'stop_covered', tookMs: 1_000 }))
      await h.bridge.drainReplies(APP)
      expect(cardText(h.patched.at(-1)!.card)).toContain('Stopped.')

      const noReplyExt = larkConversationExternalId(APP, 'oc_noreply')
      await h.bridge.dispatchInbound(h.routedDm('om_noreply', 'oc_noreply'))
      h.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: noReplyExt },
        lastAssistantMessage: 'NO_REPLY'
      })
      await vi.waitFor(() => expect(h.patched).toHaveLength(3))
      expect(cardText(h.patched[2]!.card)).toContain('Done.')
      expect(h.sentMessages).toHaveLength(3) // only the 3 Thinking cards
      expect(h.deleted).toHaveLength(0)
    } finally {
      h.close()
    }

    // 2) releaseTurnSlot on thrown start: patches status card in place (no duplicate text reply).
    const hErr = setup({
      startOutcome: async () => {
        throw new Error('seam_boom')
      }
    })
    try {
      await expect(
        hErr.bridge.dispatchInbound(hErr.routedDm('om_boom', 'oc_boom'))
      ).rejects.toThrow('seam_boom')
      expect(hErr.patched).toHaveLength(1)
      expect(hErr.patched[0]?.messageId).toBe('om_card_1')
      expect(cardText(hErr.patched[0]!.card)).toContain('could not start')
      expect(hErr.replies).toHaveLength(0) // no duplicate text error reply
      expect(hErr.deleted).toHaveLength(0)
    } finally {
      hErr.close()
    }

    // 3) releaseTurnSlot fallback when patchCardMessage fails permanently (4xx) -> falls back to replyMessage text notice.
    const hErrFb = setup({
      startOutcome: async () => ({ outcome: 'refused' }),
      failPatch: () =>
        new LarkApiError({
          httpStatus: 400,
          code: 230072,
          apiMessage: 'patch_permanently_rejected',
          path: '/open-apis/im/v1/messages/om_card_1'
        })
    })
    try {
      await hErrFb.bridge.dispatchInbound(hErrFb.routedDm('om_ref_fb', 'oc_ref_fb'))
      await vi.waitFor(() => expect(hErrFb.replies).toHaveLength(1))
      expect(hErrFb.replies[0]?.messageId).toBe('om_ref_fb')
      expect(hErrFb.deleted).toHaveLength(0)
    } finally {
      hErrFb.close()
    }

    // 4) P1-2: releaseTurnSlot uncertain timeout -> suppresses duplicate text error reply.
    const hErrTimeout = setup({
      startOutcome: async () => ({ outcome: 'refused' }),
      failPatch: () => new Error('ETIMEDOUT')
    })
    try {
      await hErrTimeout.bridge.dispatchInbound(hErrTimeout.routedDm('om_ref_to', 'oc_ref_to'))
      expect(hErrTimeout.replies).toHaveLength(0)
      expect(hErrTimeout.deleted).toHaveLength(0)
    } finally {
      hErrTimeout.close()
      warnSpy.mockRestore()
    }
  })

  it('P1-1: aborts queued activity PATCH when app is cleared while an earlier PATCH is in flight', async () => {
    const firstStarted = Promise.withResolvers<void>()
    const firstGate = Promise.withResolvers<void>()
    let patchCalls = 0
    const h = setup()
    h.raw.patchCardMessage.mockImplementation(async (messageId, card) => {
      patchCalls += 1
      if (patchCalls === 1) {
        firstStarted.resolve()
        await firstGate.promise
      }
      h.patched.push({ messageId, card })
    })
    try {
      const dmExt = larkConversationExternalId(APP, 'oc_unbind_act')
      await h.bridge.dispatchInbound(h.routedDm('om_ua_1', 'oc_unbind_act'))
      h.emit({
        kind: 'activity',
        conversation: { source: 'lark', externalId: dmExt },
        text: 'Step 1'
      })
      await firstStarted.promise

      // Queue a second activity update behind Step 1, then unbind before Step 1 settles.
      h.emit({
        kind: 'activity',
        conversation: { source: 'lark', externalId: dmExt },
        text: 'Step 2'
      })
      h.bridge.clearApp(APP)
      firstGate.resolve()
      await firstGate.promise
      for (let i = 0; i < 6; i += 1) {
        await Promise.resolve()
      }

      // Only Step 1 (already in flight) completed; Step 2 was aborted after unbind.
      expect(patchCalls).toBe(1)
      expect(h.deleted).toHaveLength(0)
    } finally {
      h.close()
    }
  })

  it('P1-4: closes late-arriving deferred Turn 2 card as Done. when answer drains first, and promotes it when turn-ended arrives first', async () => {
    // Case A: Turn 2 deferred Thinking card receipt arrives AFTER both answers drain -> immediate Done. PATCH, 0 dead handoffs.
    const card2Started = Promise.withResolvers<void>()
    const card2Gate = Promise.withResolvers<void>()
    const hA = setup()
    let sendCount = 0
    hA.raw.sendMessage.mockImplementation(async (input) => {
      sendCount += 1
      hA.sentMessages.push(input)
      if (sendCount === 2) {
        card2Started.resolve()
        await card2Gate.promise
        return { messageId: 'om_card_2_late' }
      }
      return { messageId: `om_card_${sendCount}` }
    })
    try {
      const dmExt = larkConversationExternalId(APP, 'oc_p14a')
      await hA.bridge.dispatchInbound(hA.routedDm('om_t1', 'oc_p14a')) // om_card_1
      const dispatch2 = hA.bridge.dispatchInbound(hA.routedDm('om_t2', 'oc_p14a'))
      await card2Started.promise

      // Drain both Turn 1 and Turn 2 answers BEFORE Turn 2's Thinking card receipt returns.
      hA.owed.push(
        outboxRow('om_t1', dmExt, { prose: 'Turn 1 answer' }),
        outboxRow('om_t2', dmExt, { prose: 'Turn 2 answer before card' })
      )
      await hA.bridge.drainReplies(APP)
      expect(hA.sent.has('om_t1')).toBe(true)
      expect(hA.sent.has('om_t2')).toBe(true)

      // Release Turn 2's delayed card receipt -> must immediately PATCH to Done., never stay Thinking or leak into handoffs.
      card2Gate.resolve()
      await dispatch2
      await vi.waitFor(() =>
        expect(hA.patched.some((p) => p.messageId === 'om_card_2_late')).toBe(true)
      )
      const latePatch = hA.patched.find((p) => p.messageId === 'om_card_2_late')!
      expect(cardText(latePatch.card)).toContain('Done.')
      expect(cardText(latePatch.card)).not.toContain('Stop')

      // Subsequent stateOnly turn-ended events leave 0 dead handoffs.
      hA.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: dmExt },
        stateOnly: true
      })
      hA.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: dmExt },
        stateOnly: true
      })
      expect(hA.bridge.pendingStatusCardHandoffCount()).toBe(0)
      expect(hA.deleted).toHaveLength(0)
    } finally {
      hA.close()
    }

    // Case B: stateOnly turn-ended arrives while Turn 2's card POST is in flight, then receipt returns BEFORE drain -> promoted and patched with full answer!
    const card2BStarted = Promise.withResolvers<void>()
    const card2BGate = Promise.withResolvers<void>()
    const hB = setup()
    let sendCountB = 0
    hB.raw.sendMessage.mockImplementation(async (input) => {
      sendCountB += 1
      hB.sentMessages.push(input)
      if (sendCountB === 2) {
        card2BStarted.resolve()
        await card2BGate.promise
        return { messageId: 'om_card_2_promoted' }
      }
      return { messageId: `om_card_${sendCountB}` }
    })
    try {
      const dmExt = larkConversationExternalId(APP, 'oc_p14b')
      await hB.bridge.dispatchInbound(hB.routedDm('om_b1', 'oc_p14b'))
      const dispatch2B = hB.bridge.dispatchInbound(hB.routedDm('om_b2', 'oc_p14b'))
      await card2BStarted.promise

      // Both turns end stateOnly before Turn 2's card receipt returns.
      hB.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: dmExt },
        stateOnly: true
      })
      hB.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: dmExt },
        stateOnly: true
      })
      card2BGate.resolve()
      await dispatch2B

      // Now drain Turn 2 -> claims promoted card and patches it in place with full answer!
      hB.owed.push(outboxRow('om_b2', dmExt, { prose: 'Promoted Turn 2 answer' }))
      await hB.bridge.drainReplies(APP)
      expect(
        hB.patched.some(
          (p) =>
            p.messageId === 'om_card_2_promoted' &&
            cardText(p.card).includes('Promoted Turn 2 answer')
        )
      ).toBe(true)
      expect(hB.bridge.pendingStatusCardHandoffCount()).toBe(1) // only Turn 1 remains un-drained
      expect(hB.deleted).toHaveLength(0)
    } finally {
      hB.close()
    }
  })

  it('clears handoff store on clearApp/stopWatching and enforces TTL, capacity, and atomic single-claim', async () => {
    const h = setup()
    try {
      const dmExt = larkConversationExternalId(APP, 'oc_clear')
      await h.bridge.dispatchInbound(h.routedDm('om_c1', 'oc_clear'))
      h.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: dmExt },
        stateOnly: true
      })
      expect(h.bridge.pendingStatusCardHandoffCount()).toBe(1)

      h.bridge.clearApp(APP)
      expect(h.bridge.pendingStatusCardHandoffCount()).toBe(0)

      await h.bridge.dispatchInbound(h.routedDm('om_c2', 'oc_clear'))
      h.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: dmExt },
        stateOnly: true
      })
      expect(h.bridge.pendingStatusCardHandoffCount()).toBe(1)

      h.bridge.stopWatching()
      expect(h.bridge.pendingStatusCardHandoffCount()).toBe(0)
    } finally {
      h.close()
    }

    // Unit-level verification of TTL, maxEntries eviction, and atomic single claim.
    let now = 1_000
    const store = new LarkStatusCardHandoffStore({ ttlMs: 5_000, maxEntries: 2, now: () => now })
    store.register({
      appId: APP,
      externalId: `${APP}:oc_1`,
      statusMessageId: 'om_1',
      botName: 'Scout',
      startedAt: now,
      deliveryIds: ['d1', 'd2']
    })
    store.register({
      appId: APP,
      externalId: `${APP}:oc_2`,
      statusMessageId: 'om_2',
      botName: 'Scout',
      startedAt: now,
      deliveryIds: ['d3']
    })
    // Exceeding maxEntries evicts oldest (om_1).
    store.register({
      appId: APP,
      externalId: `${APP}:oc_3`,
      statusMessageId: 'om_3',
      botName: 'Scout',
      startedAt: now,
      deliveryIds: ['d4']
    })
    expect(store.size()).toBe(2)
    expect(store.claim(`${APP}:oc_1`, ['d1'])).toBeNull()

    // Atomic single claim removes all delivery keys for that entry.
    const claimed = store.claim(`${APP}:oc_2`, ['d3'])
    expect(claimed?.statusMessageId).toBe('om_2')
    expect(store.claim(`${APP}:oc_2`, ['d3'])).toBeNull()

    // TTL expiry evicts remaining entry.
    now += 6_000
    expect(store.claim(`${APP}:oc_3`, ['d4'])).toBeNull()
    expect(store.size()).toBe(0)
  })
})
