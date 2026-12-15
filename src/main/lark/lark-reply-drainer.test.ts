import { describe, expect, it, vi } from 'vitest'
import type {
  JournalConnectorReplyOutcome,
  JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { LarkApiError } from './lark-http-transport'
import { larkReplyAccount, LarkReplyDrainer, type LarkReplyDrainerDeps } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'
import { LarkStatusCardHandoffStore, type PendingLarkStatusCard } from './lark-status-card-handoff'

const APP = 'cli_a1b2c3d4e5f60001'
const OTHER_APP = 'cli_a1b2c3d4e5f60002'

function quietRow(
  index: number,
  outcome: JournalConnectorReplyOutcome = 'quiet'
): JournalConnectorReplyRow {
  const deliveryId = `d${String(index).padStart(4, '0')}`
  return {
    account: larkReplyAccount(APP),
    deliveryId,
    conversation: { source: 'lark', externalId: `${APP}:oc_${index}` },
    sessionId: 's1',
    epoch: 'e1',
    messageId: `m${index}`,
    queued: false,
    fill: { outcome, answerDeliveryId: deliveryId, filledAt: 1 }
  }
}

function answeredRow(
  index: number,
  options: {
    appId?: string
    prose?: string
    deliveryId?: string
    answerDeliveryId?: string
    externalId?: string
    tookMs?: number
  } = {}
): JournalConnectorReplyRow {
  const appId = options.appId ?? APP
  const deliveryId = options.deliveryId ?? `d${String(index).padStart(4, '0')}`
  return {
    account: larkReplyAccount(appId),
    deliveryId,
    conversation: { source: 'lark', externalId: options.externalId ?? `${appId}:oc_${index}` },
    sessionId: 's1',
    epoch: 'e1',
    messageId: `m${index}`,
    queued: false,
    fill: {
      outcome: 'answered',
      prose: options.prose ?? `answer ${index}`,
      answerDeliveryId: options.answerDeliveryId ?? deliveryId,
      tookMs: options.tookMs ?? 2_000,
      filledAt: 1
    }
  }
}

const sentKey = (deliveryId: string, appId = APP): string =>
  `${larkReplyAccount(appId)}:${deliveryId}`

type FakeClientOverrides = {
  sendMessage?: (input: {
    receiveId: string
    msgType: string
    content: Record<string, unknown>
    uuid?: string
  }) => Promise<{ messageId: string }>
  replyMessage?: (input: {
    messageId: string
    msgType: string
    content: Record<string, unknown>
    replyInThread?: boolean
    uuid?: string
  }) => Promise<{ messageId: string }>
  patchCardMessage?: (messageId: string, card: Record<string, unknown>) => Promise<void>
  uploadFile?: (input: { fileName: string; bytes: Buffer }) => Promise<{ fileKey: string }>
}

function makeFakeClient(overrides: FakeClientOverrides = {}) {
  let seq = 0
  const client = {
    sendMessage: vi.fn(
      overrides.sendMessage ??
        (async () => {
          seq += 1
          return { messageId: `om_sent_${seq}` }
        })
    ),
    replyMessage: vi.fn(
      overrides.replyMessage ??
        (async () => {
          seq += 1
          return { messageId: `om_reply_${seq}` }
        })
    ),
    patchCardMessage: vi.fn(overrides.patchCardMessage ?? (async () => {})),
    deleteMessage: vi.fn(async () => {}),
    uploadFile: vi.fn(overrides.uploadFile ?? (async () => ({ fileKey: 'fk_reply_md' })))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only client methods invoked by LarkReplyDrainer.
  return { client: client as unknown as LarkRestClient, raw: client }
}

function createDrainer(
  owed: JournalConnectorReplyRow[],
  options: Partial<
    Pick<LarkReplyDrainerDeps, 'claimStatusCards' | 'restoreStatusCard' | 'retryBaseMs'>
  > & {
    appIds?: string[]
    getClient?: (appId: string) => LarkRestClient | null
    now?: () => number
    onSent?: (keys: readonly { account: string; deliveryId: string }[]) => Promise<void>
  } = {}
) {
  const sent = new Set<string>()
  const journal: ConnectorReplyJournal = {
    read: async () => [],
    readOwed: async (account, after, limit) =>
      owed
        .filter((row) => row.account === account && !sent.has(`${account}:${row.deliveryId}`))
        .filter((row) => after === null || row.deliveryId > after)
        .slice(0, limit),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      if (options.onSent) {
        await options.onSent(keys)
      }
      keys.forEach((key) => sent.add(`${key.account}:${key.deliveryId}`))
    }
  }
  const store = new LarkStateStore(':memory:')
  const defaultClient = makeFakeClient()
  const drainer = new LarkReplyDrainer({
    stateStore: store,
    getClient: options.getClient ?? (() => defaultClient.client),
    listConnectedAppIds: () => options.appIds ?? [APP],
    getBotNameForApp: () => 'Scout',
    replyJournal: () => journal,
    replyInThreadDisabled: new Set(),
    claimStatusCards: options.claimStatusCards ?? (() => []),
    restoreStatusCard: options.restoreStatusCard,
    now: options.now,
    retryBaseMs: options.retryBaseMs
  })
  return { drainer, sent, store, defaultClient }
}

describe('LarkReplyDrainer', () => {
  it('keeps draining past the first page of owed rows in one drain call', async () => {
    const { drainer, sent, store } = createDrainer(
      Array.from({ length: 60 }, (_, i) => quietRow(i))
    )
    await drainer.drain(APP)
    expect(sent.size).toBe(60)
    store.close()
  })

  it('keeps draining and retrying one app when clearApp runs for a different app', async () => {
    vi.useFakeTimers()
    try {
      const sendStarted = Promise.withResolvers<void>()
      const sendGate = Promise.withResolvers<void>()
      let failFirst = true
      const { client } = makeFakeClient({
        sendMessage: async (input) => {
          if (input.receiveId === 'oc_0' && failFirst) {
            failFirst = false
            sendStarted.resolve()
            await sendGate.promise
            throw new Error('transient network error')
          }
          return { messageId: `om_${input.receiveId}` }
        }
      })
      const { drainer, sent, store } = createDrainer([answeredRow(0), answeredRow(1)], {
        retryBaseMs: 50,
        getClient: () => client
      })

      const firstDrain = drainer.drain(APP)
      await sendStarted.promise
      drainer.clearApp(OTHER_APP)
      sendGate.resolve()
      await firstDrain

      expect(sent.has(sentKey('d0001'))).toBe(true)
      expect(sent.has(sentKey('d0000'))).toBe(false)
      await vi.advanceTimersByTimeAsync(60)
      expect(sent.has(sentKey('d0000'))).toBe(true)

      drainer.stop()
      store.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it("cancels the cleared app's own in-flight drain", async () => {
    const sendStarted = Promise.withResolvers<void>()
    const sendGate = Promise.withResolvers<void>()
    const { client } = makeFakeClient({
      sendMessage: async (input) => {
        if (input.receiveId === 'oc_0') {
          sendStarted.resolve()
          await sendGate.promise
        }
        return { messageId: `om_${input.receiveId}` }
      }
    })
    const { drainer, sent, store } = createDrainer([answeredRow(0), answeredRow(1)], {
      getClient: () => client
    })

    const drainPromise = drainer.drain(APP)
    await sendStarted.promise
    drainer.clearApp(APP)
    sendGate.resolve()
    await drainPromise

    expect(sent.has(sentKey('d0000'))).toBe(false)
    expect(sent.has(sentKey('d0001'))).toBe(false)
    store.close()
  })

  it('R2 #1: aborts group reply_in_thread fallback and quiet journal.sent after clearApp', async () => {
    // 1) Group reply_in_thread=true fails with 400 after clearApp -> no plain fallback, no journal.sent.
    const replyStarted = Promise.withResolvers<void>()
    const replyGate = Promise.withResolvers<void>()
    const replyCalls: boolean[] = []
    const { client, raw } = makeFakeClient({
      replyMessage: async (input) => {
        replyCalls.push(Boolean(input.replyInThread))
        if (input.replyInThread) {
          replyStarted.resolve()
          await replyGate.promise
          throw new LarkApiError({
            httpStatus: 400,
            code: 230070,
            apiMessage: 'reply_in_thread unsupported',
            path: '/open-apis/im/v1/messages/om_root/reply'
          })
        }
        return { messageId: 'om_should_not_send' }
      }
    })
    const { drainer, sent, store } = createDrainer(
      [
        answeredRow(1, {
          externalId: `${APP}:omt_1`,
          deliveryId: 'om_grp_r2',
          prose: 'Group answer'
        })
      ],
      { getClient: () => client }
    )
    store.upsertThread({
      appId: APP,
      threadId: 'omt_1',
      rootMessageId: 'om_root',
      chatId: 'oc_grp',
      botId: 'bot-1',
      now: 1_000
    })

    const draining = drainer.drain(APP)
    await replyStarted.promise
    drainer.clearApp(APP)
    replyGate.resolve()
    await draining

    expect(replyCalls).toEqual([true])
    expect(sent.has(sentKey('om_grp_r2'))).toBe(false)
    expect(raw.deleteMessage).not.toHaveBeenCalled()
    store.close()

    // 2) Quiet terminal PATCH resolves after clearApp -> must NOT confirm journal.sent.
    const quietStarted = Promise.withResolvers<void>()
    const quietGate = Promise.withResolvers<void>()
    const handoffs = new LarkStatusCardHandoffStore()
    handoffs.register({
      appId: APP,
      externalId: `${APP}:oc_0`,
      statusMessageId: 'om_q_unbind',
      botName: 'Scout',
      startedAt: 1_000,
      deliveryIds: ['d0000']
    })
    const qClient = makeFakeClient({
      patchCardMessage: async () => {
        quietStarted.resolve()
        await quietGate.promise
      }
    })
    const qDrainer = createDrainer([quietRow(0, 'quiet')], {
      getClient: () => qClient.client,
      claimStatusCards: (ext, ids) => handoffs.claimAll(ext, ids)
    })
    const qRun = qDrainer.drainer.drain(APP)
    await quietStarted.promise
    qDrainer.drainer.clearApp(APP)
    quietGate.resolve()
    await qRun

    expect(qDrainer.sent.has(sentKey('d0000'))).toBe(false)
    qDrainer.store.close()
  })

  it('R2 #3: refreshes handoff TTL timestamp on restore so quiet retries across 15m TTL never confirm empty', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      let nowMs = 1_000
      const handoffs = new LarkStatusCardHandoffStore({ now: () => nowMs })
      handoffs.register({
        appId: APP,
        externalId: `${APP}:oc_0`,
        statusMessageId: 'om_ttl_quiet',
        botName: 'Scout',
        startedAt: nowMs,
        deliveryIds: ['d0000']
      })
      let attempts = 0
      const { client, raw } = makeFakeClient({
        patchCardMessage: async () => {
          attempts += 1
          if (attempts === 1) {
            throw new Error('transient network error')
          }
        }
      })
      const { drainer, sent, store } = createDrainer([quietRow(0, 'quiet')], {
        retryBaseMs: 60_000,
        getClient: () => client,
        claimStatusCards: (ext, ids) => handoffs.claimAll(ext, ids),
        restoreStatusCard: (c) => handoffs.restore(c),
        now: () => nowMs
      })

      // First failure happens at 14m50s; restore refreshes handedOffAt to 14m50s.
      nowMs += 14 * 60 * 1_000 + 50_000
      await drainer.drain(APP)
      expect(attempts).toBe(1)
      expect(sent.has(sentKey('d0000'))).toBe(false)
      expect(handoffs.size()).toBe(1)

      // Advance past original 15m TTL (now 15m20s since initial handoff, only 30s since restore).
      nowMs += 30_000
      await drainer.drain(APP)
      expect(attempts).toBe(2)
      expect(sent.has(sentKey('d0000'))).toBe(true)
      expect(handoffs.size()).toBe(0)
      expect(raw.deleteMessage).not.toHaveBeenCalled()
      drainer.stop()
      store.close()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('P1-1: aborts >24 KiB file send, leaves progress clean, and skips journal.sent when clearApp runs during summary PATCH', async () => {
    const patchStarted = Promise.withResolvers<void>()
    const patchGate = Promise.withResolvers<void>()
    const { client, raw } = makeFakeClient({
      patchCardMessage: async () => {
        patchStarted.resolve()
        await patchGate.promise
      }
    })
    const handoffs = new LarkStatusCardHandoffStore()
    handoffs.register({
      appId: APP,
      externalId: `${APP}:oc_1`,
      statusMessageId: 'om_status_long_unbind',
      botName: 'Scout',
      startedAt: 1_000,
      deliveryIds: ['om_long_unbind']
    })
    const { drainer, sent, store } = createDrainer(
      [answeredRow(1, { prose: 'L'.repeat(26_000), deliveryId: 'om_long_unbind' })],
      {
        getClient: () => client,
        claimStatusCards: (ext, ids) => handoffs.claimAll(ext, ids),
        restoreStatusCard: (c) => handoffs.restore(c)
      }
    )

    const draining = drainer.drain(APP)
    await patchStarted.promise
    drainer.clearApp(APP)
    patchGate.resolve()
    await draining

    expect(raw.sendMessage).not.toHaveBeenCalled()
    expect(sent.has(sentKey('om_long_unbind'))).toBe(false)
    expect(drainer.deliveryProgressCount()).toBe(0)
    expect(raw.deleteMessage).not.toHaveBeenCalled()
    store.close()
  })

  it("drains another app's row that shares a delivery id with one in flight", async () => {
    const gate = Promise.withResolvers<void>()
    const clients = new Map<string, LarkRestClient>([
      [
        APP,
        makeFakeClient({
          sendMessage: async () => {
            await gate.promise
            return { messageId: 'om_app1' }
          }
        }).client
      ],
      [OTHER_APP, makeFakeClient().client]
    ])
    const { drainer, sent, store } = createDrainer(
      [
        answeredRow(0, { appId: APP, deliveryId: 'om_shared' }),
        answeredRow(0, { appId: OTHER_APP, deliveryId: 'om_shared' })
      ],
      {
        appIds: [APP, OTHER_APP],
        getClient: (appId) => clients.get(appId) ?? null
      }
    )

    const draining = drainer.drain()
    await vi.waitFor(() => expect(sent.has(sentKey('om_shared', OTHER_APP))).toBe(true))
    gate.resolve()
    await draining

    expect(sent.has(sentKey('om_shared'))).toBe(true)
    store.close()
  })

  it('delivers later replies while a full page of earlier replies keeps failing', async () => {
    const { client } = makeFakeClient({
      sendMessage: async (input) => {
        if (input.receiveId !== 'oc_50') {
          throw new Error('bot left the chat')
        }
        return { messageId: 'om_50' }
      }
    })
    const { drainer, sent, store } = createDrainer(
      Array.from({ length: 51 }, (_, i) => answeredRow(i)),
      { getClient: () => client }
    )

    await drainer.drain(APP)

    expect(sent.has(sentKey('d0050'))).toBe(true)
    expect(sent.has(sentKey('d0000'))).toBe(false)
    drainer.stop()
    store.close()
  })

  it('patches >24 KiB summaryCard in place once and retries only reply.md when file send fails', async () => {
    vi.useFakeTimers()
    try {
      let fileAttempts = 0
      const patched: { id: string; card: Record<string, unknown> }[] = []
      const sentMsgs: { msgType: string; uuid?: string }[] = []
      const { client, raw } = makeFakeClient({
        patchCardMessage: async (id, card) => {
          patched.push({ id, card })
        },
        sendMessage: async (input) => {
          if (input.msgType === 'file') {
            fileAttempts += 1
            if (fileAttempts === 1) {
              throw new Error('transient 503 on file attachment')
            }
          }
          sentMsgs.push({ msgType: input.msgType, uuid: input.uuid })
          return { messageId: `om_file_${fileAttempts}` }
        }
      })

      let claimedOnce = false
      const restored: PendingLarkStatusCard[] = []
      const { drainer, sent, store } = createDrainer(
        [answeredRow(1, { prose: 'L'.repeat(26_000), deliveryId: 'om_long_1' })],
        {
          retryBaseMs: 30,
          getClient: () => client,
          claimStatusCards: () => {
            if (claimedOnce) {
              return []
            }
            claimedOnce = true
            return [
              {
                appId: APP,
                externalId: `${APP}:oc_1`,
                statusMessageId: 'om_status_long_1',
                botName: 'Scout',
                startedAt: 1_000,
                handedOffAt: 2_000,
                deliveryIds: ['om_long_1']
              }
            ]
          },
          restoreStatusCard: (card) => restored.push(card)
        }
      )

      await drainer.drain(APP)
      expect(sent.has(sentKey('om_long_1'))).toBe(false)
      expect(patched).toHaveLength(1)
      expect(patched[0]?.id).toBe('om_status_long_1')
      expect(restored).toHaveLength(0)

      await vi.advanceTimersByTimeAsync(40)
      expect(sent.has(sentKey('om_long_1'))).toBe(true)
      expect(patched).toHaveLength(1)
      expect(sentMsgs).toEqual([{ msgType: 'file', uuid: 'om_long_1:file' }])
      expect(drainer.deliveryProgressCount()).toBe(0)
      expect(raw.deleteMessage).not.toHaveBeenCalled()

      drainer.stop()
      store.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('P1-2: retains statusMessageId and retries idempotent PATCH on timeout without POSTing a duplicate card, and falls back only on permanent 4xx', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      // 1) Uncertain timeout on PATCH -> zero POSTs, card restored, retry PATCHes same card.
      let attempts = 0
      const handoffs = new LarkStatusCardHandoffStore()
      handoffs.register({
        appId: APP,
        externalId: `${APP}:oc_1`,
        statusMessageId: 'om_timeout_card',
        botName: 'Scout',
        startedAt: 1_000,
        deliveryIds: ['om_to_1']
      })
      const { client, raw } = makeFakeClient({
        patchCardMessage: async () => {
          attempts += 1
          if (attempts === 1) {
            throw new Error('ETIMEDOUT')
          }
        }
      })
      const { drainer, sent, store } = createDrainer(
        [answeredRow(1, { prose: 'Idempotent answer', deliveryId: 'om_to_1' })],
        {
          retryBaseMs: 30,
          getClient: () => client,
          claimStatusCards: (ext, ids) => handoffs.claimAll(ext, ids),
          restoreStatusCard: (c) => handoffs.restore(c)
        }
      )

      await drainer.drain(APP)
      expect(sent.has(sentKey('om_to_1'))).toBe(false)
      expect(raw.sendMessage).not.toHaveBeenCalled()
      expect(handoffs.size()).toBe(1)

      await vi.advanceTimersByTimeAsync(40)
      expect(sent.has(sentKey('om_to_1'))).toBe(true)
      expect(raw.patchCardMessage).toHaveBeenCalledTimes(2)
      expect(raw.sendMessage).not.toHaveBeenCalled()
      expect(raw.deleteMessage).not.toHaveBeenCalled()
      drainer.stop()
      store.close()

      // 2) Permanent 400 on patchCardMessage falls back to sendMessage preserving uuid.
      const sentMsgs: { msgType: string; uuid?: string }[] = []
      const fb = makeFakeClient({
        patchCardMessage: async () => {
          throw new LarkApiError({
            httpStatus: 400,
            code: 230072,
            apiMessage: 'card expired',
            path: '/open-apis/im/v1/messages/om_expired'
          })
        },
        sendMessage: async (input) => {
          sentMsgs.push({ msgType: input.msgType, uuid: input.uuid })
          return { messageId: 'om_fallback_1' }
        }
      })
      const d2 = createDrainer(
        [answeredRow(1, { prose: 'Fallback answer', deliveryId: 'om_fb_1' })],
        {
          getClient: () => fb.client,
          claimStatusCards: () => [
            {
              appId: APP,
              externalId: `${APP}:oc_1`,
              statusMessageId: 'om_expired',
              botName: 'Scout',
              startedAt: 1_000,
              handedOffAt: 2_000,
              deliveryIds: ['om_fb_1']
            }
          ]
        }
      )

      await d2.drainer.drain(APP)
      expect(d2.sent.has(sentKey('om_fb_1'))).toBe(true)
      expect(sentMsgs).toEqual([{ msgType: 'interactive', uuid: 'om_fb_1' }])
      expect(fb.raw.deleteMessage).not.toHaveBeenCalled()
      d2.store.close()
    } finally {
      warnSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('P1-3: retries quiet/stop_covered terminal PATCH on transient network error and skips only permanent 4xx', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      let attempts = 0
      const handoffs = new LarkStatusCardHandoffStore()
      handoffs.register({
        appId: APP,
        externalId: `${APP}:oc_0`,
        statusMessageId: 'om_quiet_card',
        botName: 'Scout',
        startedAt: 1_000,
        deliveryIds: ['d0000']
      })
      handoffs.register({
        appId: APP,
        externalId: `${APP}:oc_1`,
        statusMessageId: 'om_perm_quiet_card',
        botName: 'Scout',
        startedAt: 1_000,
        deliveryIds: ['d0001']
      })
      const { client, raw } = makeFakeClient({
        patchCardMessage: async (id) => {
          if (id === 'om_quiet_card') {
            attempts += 1
            if (attempts === 1) {
              throw new Error('network reset')
            }
          }
          if (id === 'om_perm_quiet_card') {
            throw new LarkApiError({
              httpStatus: 400,
              code: 230072,
              apiMessage: 'card expired',
              path: '/open-apis/im/v1/messages/om_perm_quiet_card'
            })
          }
        }
      })
      const { drainer, sent, store } = createDrainer(
        [quietRow(0, 'quiet'), quietRow(1, 'stop_covered')],
        {
          retryBaseMs: 30,
          getClient: () => client,
          claimStatusCards: (ext, ids) => handoffs.claimAll(ext, ids),
          restoreStatusCard: (c) => handoffs.restore(c)
        }
      )

      await drainer.drain(APP)
      // Transient failure kept card & did NOT mark sent; permanent 400 skipped cleanly.
      expect(sent.has(sentKey('d0000'))).toBe(false)
      expect(sent.has(sentKey('d0001'))).toBe(true)
      expect(handoffs.size()).toBe(1)

      await vi.advanceTimersByTimeAsync(40)
      expect(sent.has(sentKey('d0000'))).toBe(true)
      expect(handoffs.size()).toBe(0)
      expect(raw.sendMessage).not.toHaveBeenCalled()
      expect(raw.deleteMessage).not.toHaveBeenCalled()
      drainer.stop()
      store.close()
    } finally {
      warnSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('P1-5: finalizes all status cards sharing one answerDeliveryId (primary answer + secondary Answered above.)', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const ext = `${APP}:oc_shared`
      const handoffs = new LarkStatusCardHandoffStore()
      handoffs.register({
        appId: APP,
        externalId: ext,
        statusMessageId: 'om_primary',
        botName: 'Scout',
        startedAt: 1_000,
        deliveryIds: ['d_1']
      })
      handoffs.register({
        appId: APP,
        externalId: ext,
        statusMessageId: 'om_secondary',
        botName: 'Scout',
        startedAt: 1_500,
        deliveryIds: ['d_2']
      })
      let secAttempts = 0
      const patched: { id: string; text: string }[] = []
      const { client, raw } = makeFakeClient({
        patchCardMessage: async (id, card) => {
          if (id === 'om_secondary') {
            secAttempts += 1
            if (secAttempts === 1) {
              throw new Error('secondary transient timeout')
            }
          }
          patched.push({ id, text: JSON.stringify(card) })
        }
      })
      const { drainer, sent, store } = createDrainer(
        [
          answeredRow(1, {
            externalId: ext,
            deliveryId: 'd_1',
            answerDeliveryId: 'd_1',
            prose: 'Shared final answer'
          }),
          answeredRow(2, {
            externalId: ext,
            deliveryId: 'd_2',
            answerDeliveryId: 'd_1',
            prose: 'Shared final answer'
          })
        ],
        {
          retryBaseMs: 30,
          getClient: () => client,
          claimStatusCards: (e, ids) => handoffs.claimAll(e, ids),
          restoreStatusCard: (c) => handoffs.restore(c)
        }
      )

      await drainer.drain(APP)
      // Primary patched once; secondary failed transiently and was restored -> not sent yet.
      expect(sent.size).toBe(0)
      expect(patched).toHaveLength(1)
      expect(patched[0]?.id).toBe('om_primary')
      expect(patched[0]?.text).toContain('Shared final answer')
      expect(handoffs.size()).toBe(1)

      // Retry skips primary (P1-6) and finishes only secondary card.
      await vi.advanceTimersByTimeAsync(40)
      expect(sent.has(sentKey('d_1'))).toBe(true)
      expect(sent.has(sentKey('d_2'))).toBe(true)
      expect(patched).toHaveLength(2)
      expect(patched[1]?.id).toBe('om_secondary')
      expect(patched[1]?.text).toContain('Answered above.')
      expect(patched[1]?.text).not.toContain('Stop')
      expect(raw.sendMessage).not.toHaveBeenCalled()
      expect(raw.deleteMessage).not.toHaveBeenCalled()
      drainer.stop()
      store.close()
    } finally {
      warnSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('P1-6: does not POST a duplicate card when journal.sent fails once after short reply PATCH succeeds', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      let sentAttempts = 0
      const handoffs = new LarkStatusCardHandoffStore()
      handoffs.register({
        appId: APP,
        externalId: `${APP}:oc_1`,
        statusMessageId: 'om_short_1',
        botName: 'Scout',
        startedAt: 1_000,
        deliveryIds: ['d_short']
      })
      const { client, raw } = makeFakeClient()
      const { drainer, sent, store } = createDrainer(
        [answeredRow(1, { deliveryId: 'd_short', prose: 'Short reply body' })],
        {
          retryBaseMs: 30,
          getClient: () => client,
          claimStatusCards: (ext, ids) => handoffs.claimAll(ext, ids),
          restoreStatusCard: (c) => handoffs.restore(c),
          onSent: async () => {
            sentAttempts += 1
            if (sentAttempts === 1) {
              throw new Error('sqlite busy')
            }
          }
        }
      )

      await drainer.drain(APP)
      expect(sent.has(sentKey('d_short'))).toBe(false)
      expect(raw.patchCardMessage).toHaveBeenCalledTimes(1)
      expect(raw.sendMessage).not.toHaveBeenCalled()
      expect(drainer.deliveryProgressCount()).toBe(1)

      // Retry commits journal.sent with zero additional PATCH or POST, then clears memory progress.
      await vi.advanceTimersByTimeAsync(40)
      expect(sent.has(sentKey('d_short'))).toBe(true)
      expect(raw.patchCardMessage).toHaveBeenCalledTimes(1)
      expect(raw.sendMessage).not.toHaveBeenCalled()
      expect(drainer.deliveryProgressCount()).toBe(0)
      expect(raw.deleteMessage).not.toHaveBeenCalled()
      drainer.stop()
      store.close()
    } finally {
      warnSpy.mockRestore()
      vi.useRealTimers()
    }
  })
})
