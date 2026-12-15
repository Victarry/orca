import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { LarkBridge } from './lark-bridge'
import { LarkLifecycleAbortedError } from './lark-bridge-delivery'
import { LarkApiError } from './lark-http-transport'
import { larkConversationExternalId } from './lark-message-text'
import { retryTransientLarkPatch } from './lark-patch-retry'
import { larkReplyAccount } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage, LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'

const APP = 'cli_a1b2c3d4e5f60001'

function setupBridge(
  opts: {
    startOutcome?: () => Promise<{ outcome: string }>
    failPatch?: (messageId: string, callCount: number) => Error | null
  } = {}
) {
  let msgSeq = 0
  let patchSeq = 0
  const patched: { messageId: string; card: Record<string, unknown> }[] = []
  const sentMessages: Record<string, unknown>[] = []
  const replies: Record<string, unknown>[] = []
  const deleted: string[] = []
  const raw = {
    addReaction: vi.fn(async () => ({ reactionId: 'r' })),
    sendMessage: vi.fn(async (input: Record<string, unknown>) => {
      sentMessages.push(input)
      msgSeq += 1
      return { messageId: `om_card_${msgSeq}` }
    }),
    replyMessage: vi.fn(async (input: Record<string, unknown>) => {
      replies.push(input)
      msgSeq += 1
      return { messageId: `om_reply_${msgSeq}` }
    }),
    patchCardMessage: vi.fn(async (messageId: string, card: Record<string, unknown>) => {
      patchSeq += 1
      const err = opts.failPatch?.(messageId, patchSeq)
      if (err) {
        throw err
      }
      patched.push({ messageId, card })
    }),
    deleteMessage: vi.fn(async (id: string) => {
      deleted.push(id)
    }),
    uploadFile: vi.fn(async () => ({ fileKey: 'fk_1' }))
  }
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Set<string>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: focused seam stub for retry tests.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: (key: { externalId: string }) =>
      linked.has(key.externalId) ? { sessionId: 's1' } : null,
    start: async (_h: unknown, key: { externalId: string }) => {
      const initial = opts.startOutcome ? await opts.startOutcome() : { outcome: 'accepted' }
      if (initial.outcome === 'accepted') {
        linked.add(key.externalId)
      }
      return { initial }
    },
    send: async () => ({ outcome: 'accepted' })
  } as unknown as ExternalConversationSeam
  const owed: JournalConnectorReplyRow[] = []
  const sent = new Set<string>()
  const journal: ConnectorReplyJournal = {
    read: async () => [],
    readOwed: async (_a, after, limit) =>
      owed
        .filter((row) => !sent.has(row.deliveryId))
        .filter((row) => after === null || row.deliveryId > after)
        .slice(0, limit),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      keys.forEach((k) => sent.add(k.deliveryId))
    }
  }
  const store = new LarkStateStore(':memory:')
  const bridge = new LarkBridge({
    seam: () => seam,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host is unused when seam is stubbed.
    host: () => ({}) as never,
    stateStore: store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: client double covers methods invoked by LarkBridge.
    getClient: () => raw as unknown as LarkRestClient,
    listConnectedAppIds: () => [APP],
    getBotNameForApp: () => 'Scout',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: router is unused in retry tests.
    getRouter: () => ({ registerPendingPrompt: () => {} }) as unknown as LarkRouter,
    replyJournal: () => journal,
    patchRetryBaseMs: 0
  })
  const bot = makeTestBot({ id: 'bot-1', name: 'Scout' })
  const routedDm = (messageId: string, chatId: string): LarkRoutedMessage =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only fields set here.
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
  const emit = (event: Record<string, unknown>) => {
    for (const listener of listeners) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: focused seam event fixture.
      listener(event as never)
    }
  }
  const close = () => {
    bridge.stopWatching()
    store.close()
  }
  return { bridge, raw, patched, sentMessages, replies, deleted, owed, routedDm, emit, close }
}

describe('R2 #2 bounded transient PATCH retry for non-drainer paths', () => {
  it('stops retrying immediately on permanent 4xx or lifecycle abort', async () => {
    let attempts = 0
    await expect(
      retryTransientLarkPatch(
        async () => {
          attempts += 1
          throw new LarkApiError({
            httpStatus: 400,
            code: 230072,
            apiMessage: 'expired',
            path: '/open-apis/im/v1/messages/om_1'
          })
        },
        { retryBaseMs: 0 }
      )
    ).rejects.toBeInstanceOf(LarkApiError)
    expect(attempts).toBe(1)

    let active = true
    let abortAttempts = 0
    await expect(
      retryTransientLarkPatch(
        async () => {
          abortAttempts += 1
          active = false
          throw new Error('transient')
        },
        { retryBaseMs: 0, isStillActive: () => active }
      )
    ).rejects.toThrow('transient')
    expect(abortAttempts).toBe(1)

    await expect(
      retryTransientLarkPatch(async () => 'ok', { retryBaseMs: 0, isStillActive: () => false })
    ).rejects.toBeInstanceOf(LarkLifecycleAbortedError)
  })

  it('retries direct turn-ended body/NO_REPLY, releaseTurnSlot, and late deferred card Done. on transient error', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    // 1) Direct turn-ended body + direct NO_REPLY recover from 1 transient PATCH error each.
    const h = setupBridge({
      failPatch: (_id, count) => (count === 1 || count === 3 ? new Error('transient_reset') : null)
    })
    try {
      const bodyExt = larkConversationExternalId(APP, 'oc_r2_body')
      await h.bridge.dispatchInbound(h.routedDm('om_r2_1', 'oc_r2_body'))
      h.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: bodyExt },
        lastAssistantMessage: 'Recovered direct answer'
      })
      await vi.waitFor(() => expect(h.patched).toHaveLength(1))
      expect(JSON.stringify(h.patched[0]!.card)).toContain('Recovered direct answer')
      expect(h.sentMessages).toHaveLength(1)

      const quietExt = larkConversationExternalId(APP, 'oc_r2_quiet')
      await h.bridge.dispatchInbound(h.routedDm('om_r2_2', 'oc_r2_quiet'))
      h.emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId: quietExt },
        lastAssistantMessage: 'NO_REPLY'
      })
      await vi.waitFor(() => expect(h.patched).toHaveLength(2))
      expect(JSON.stringify(h.patched[1]!.card)).toContain('Done.')
      expect(h.deleted).toHaveLength(0)
    } finally {
      h.close()
    }

    // 2) Dispatch failure releaseTurnSlot recovers on retry and updates error card in place.
    let errAttempts = 0
    const hErr = setupBridge({
      startOutcome: async () => ({ outcome: 'refused' }),
      failPatch: () => {
        errAttempts += 1
        return errAttempts === 1 ? new Error('transient_503') : null
      }
    })
    try {
      await hErr.bridge.dispatchInbound(hErr.routedDm('om_r2_ref', 'oc_r2_ref'))
      expect(errAttempts).toBe(2)
      expect(hErr.patched).toHaveLength(1)
      expect(JSON.stringify(hErr.patched[0]!.card)).toContain('could not start')
      expect(hErr.replies).toHaveLength(0)
      expect(hErr.deleted).toHaveLength(0)
    } finally {
      hErr.close()
    }

    // 3) Late-arriving deferred Turn 2 card Done. closeout retries once on transient error.
    const card2Started = Promise.withResolvers<void>()
    const card2Gate = Promise.withResolvers<void>()
    let lateDoneAttempts = 0
    const hLate = setupBridge({
      failPatch: (id) => {
        if (id === 'om_r2_late') {
          lateDoneAttempts += 1
          return lateDoneAttempts === 1 ? new Error('transient_late_done') : null
        }
        return null
      }
    })
    let sendSeq = 0
    hLate.raw.sendMessage.mockImplementation(async (input) => {
      sendSeq += 1
      hLate.sentMessages.push(input)
      if (sendSeq === 2) {
        card2Started.resolve()
        await card2Gate.promise
        return { messageId: 'om_r2_late' }
      }
      return { messageId: `om_card_${sendSeq}` }
    })
    try {
      const dmExt = larkConversationExternalId(APP, 'oc_r2_late')
      await hLate.bridge.dispatchInbound(hLate.routedDm('om_l1', 'oc_r2_late'))
      const d2 = hLate.bridge.dispatchInbound(hLate.routedDm('om_l2', 'oc_r2_late'))
      await card2Started.promise
      hLate.owed.push(
        {
          account: larkReplyAccount(APP),
          deliveryId: 'om_l1',
          conversation: { source: 'lark', externalId: dmExt },
          sessionId: 's1',
          epoch: 'e1',
          messageId: 'om_l1',
          queued: false,
          fill: { outcome: 'answered', prose: 'A1', answerDeliveryId: 'om_l1', filledAt: 1 }
        },
        {
          account: larkReplyAccount(APP),
          deliveryId: 'om_l2',
          conversation: { source: 'lark', externalId: dmExt },
          sessionId: 's1',
          epoch: 'e1',
          messageId: 'om_l2',
          queued: false,
          fill: { outcome: 'answered', prose: 'A2', answerDeliveryId: 'om_l2', filledAt: 1 }
        }
      )
      await hLate.bridge.drainReplies(APP)
      card2Gate.resolve()
      await d2
      await vi.waitFor(() =>
        expect(hLate.patched.some((p) => p.messageId === 'om_r2_late')).toBe(true)
      )
      expect(lateDoneAttempts).toBe(2)
      expect(hLate.deleted).toHaveLength(0)
    } finally {
      hLate.close()
      warnSpy.mockRestore()
    }
  })
})
