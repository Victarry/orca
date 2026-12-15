import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { BOT_LARK_OFF } from '../../../../shared/connector-bot-lark-contract'
import { setSecretStore } from '../../../../shared/secure-storage/secret-store'
import { LarkCredentialStore } from '../../../lark/lark-credential-store'
import { LarkHostService } from '../../../lark/lark-host-service'
import { LarkRestClient } from '../../../lark/lark-rest-client'
import { LarkStateStore } from '../../../lark/lark-state-store'
import type { RpcContext } from '../core'
import { BOT_LARK_METHODS } from './bots-lark'

const APP_ID = 'cli_a1b2c3d4e5f60001'
const APP_ID_QR = 'cli_a1b2c3d4e5f60002'
const APP_SECRET = 'sec_never_leak_9999'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

async function callMethod<T>(name: string, params: unknown, ctx: RpcContext): Promise<T> {
  const method = BOT_LARK_METHODS.find((m) => m.name === name)
  if (!method) {
    throw new Error(`Missing RPC method ${name}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dynamic RPC dispatch by name in unit test
  return (method.handler as (p: unknown, c: RpcContext) => Promise<T>)(params, ctx)
}

function makeBot(larkApps: Bot['larkApps'] = []): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Bot record for RPC unit tests
  return {
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-scout',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsInput: true, done: true },
    members: [
      { source: 'lark', id: 'ou_daniel', workspaceId: APP_ID, label: 'Daniel Cho' },
      { source: 'lark', id: 'ou_priya', workspaceId: APP_ID_QR, label: 'Priya Nair' }
    ],
    slack: null,
    linear: null,
    github: null,
    larkApps,
    chatSessionId: null,
    createdAt: 1_700_000_000_000
  } as unknown as Bot
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('BOT_LARK_METHODS', () => {
  let tmpDir: string
  let previousSecretStore: PropertyDescriptor | undefined
  let store: LarkCredentialStore
  let stateStore: LarkStateStore
  let host: LarkHostService
  let bots: Bot[]
  let ctx: RpcContext

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-lark-rpc-'))
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (plaintext) => Buffer.from(plaintext, 'utf-8'),
      decryptString: (ciphertext) => ciphertext.toString('utf-8')
    })
    store = new LarkCredentialStore(join(tmpDir, 'lark-apps.enc'))
    stateStore = new LarkStateStore(join(tmpDir, 'lark-state.json'))
    bots = [makeBot()]
    host = new LarkHostService({
      userDataPath: tmpDir,
      credentialStore: store,
      stateStore,
      getBots: () => bots,
      seam: () => null,
      host: () => ({}),
      connectRetryBaseMs: 25
    })
    vi.spyOn(host.wsManager, 'connectApp').mockResolvedValue(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext carrying runtime.bots and runtime.larkHost
    ctx = {
      runtime: {
        larkHost: host,
        bots: {
          list: () => bots,
          update: async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
            bots = bots.map((b) => (b.id === id ? { ...b, ...updater(b) } : b))
            return bots.find((b) => b.id === id)
          }
        }
      }
    } as unknown as RpcContext
  })

  afterEach(async () => {
    delete process.env.ORCA_TEST_LARK_CONNECTOR
    if (previousSecretStore) {
      Object.defineProperty(globalThis, SECRET_STORE_SLOT, previousSecretStore)
    } else {
      Reflect.deleteProperty(globalThis, SECRET_STORE_SLOT)
    }
    vi.restoreAllMocks()
    host.stop()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns BOT_LARK_OFF for all 19 methods when the switch is off', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '0'
    const sampleParams: Record<string, unknown> = {
      'bots.lark.state': null,
      'bots.lark.startQr': { botId: 'bot-scout', region: 'feishu' },
      'bots.lark.pollQr': { sessionId: 'sess-1' },
      'bots.lark.cancelQr': { sessionId: 'sess-1' },
      'bots.lark.connectManual': {
        botId: 'bot-scout',
        region: 'feishu',
        appId: APP_ID,
        appSecret: APP_SECRET
      },
      'bots.lark.completePairing': { appId: APP_ID },
      'bots.lark.checkApproval': { appId: APP_ID },
      'bots.lark.people': { appId: APP_ID, query: '' },
      'bots.lark.listChats': { appId: APP_ID },
      'bots.lark.setAutoReplyChats': { appId: APP_ID, chatIds: ['oc_1'] },
      'bots.lark.disconnect': { botId: 'bot-scout', appId: APP_ID },
      'bots.lark.exportDiagnostics': { appId: APP_ID },
      'bots.lark.cliStatus': { bot: 'bot-scout' },
      'bots.lark.cliChats': { bot: 'bot-scout' },
      'bots.lark.cliRead': { bot: 'bot-scout', target: 'oc_123' },
      'bots.lark.cliSend': { bot: 'bot-scout', target: 'owner', text: 'hi' },
      'bots.lark.cliReact': { bot: 'bot-scout', messageId: 'om_1', emoji: 'THUMBSUP' },
      'bots.lark.cliReply': {
        callerSessionId: 'sess-1',
        replyTicket: 'ticket-1',
        replyId: 'rep-1',
        text: 'hi'
      },
      'bots.lark.cliUploadChunk': {
        uploadId: 'up-1',
        fileName: 'a.txt',
        totalBytes: 4,
        offset: 0,
        contentBase64: 'YWJjZA=='
      }
    }
    expect(BOT_LARK_METHODS).toHaveLength(19)
    for (const method of BOT_LARK_METHODS) {
      const res = await callMethod(method.name, sampleParams[method.name], ctx)
      expect(res, method.name).toEqual({ ok: false, error: BOT_LARK_OFF })
    }
  })

  it('runs startQr, pollQr (pending -> domain_switched -> save retry -> connected) and cancelQr', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    let pollCalls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const form = new URLSearchParams(String(init?.body ?? ''))
      const action = form.get('action')
      if (action === 'init') {
        return jsonResponse({ ok: true })
      }
      if (action === 'begin') {
        return jsonResponse({
          device_code: 'dev_qr_001',
          verification_uri_complete: 'https://accounts.feishu.cn/app/reg?code=dev_qr_001',
          interval: 2,
          expires_in: 600
        })
      }
      if (action === 'poll') {
        pollCalls += 1
        if (pollCalls === 1) {
          return jsonResponse({ error: 'authorization_pending' }, 400)
        }
        if (pollCalls === 2) {
          return jsonResponse({
            error: 'authorization_pending',
            user_info: { tenant_brand: 'lark' }
          })
        }
        return jsonResponse({
          client_id: APP_ID_QR,
          client_secret: APP_SECRET,
          user_info: {
            open_id: 'ou_owner_maya',
            name: 'Maya Lin',
            tenant_brand: 'lark',
            tenant_name: 'Northstar Labs'
          }
        })
      }
      return jsonResponse({}, 404)
    })
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'active',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })

    const started = await callMethod<{
      ok: boolean
      value?: { sessionId: string; region: string }
    }>('bots.lark.startQr', { botId: 'bot-scout', region: 'feishu' }, ctx)
    expect(started.ok).toBe(true)
    const sessionId = started.value!.sessionId

    expect(await callMethod('bots.lark.pollQr', { sessionId }, ctx)).toEqual({
      ok: true,
      value: { status: 'pending', region: 'feishu', nextIntervalSec: 2 }
    })
    expect(await callMethod('bots.lark.pollQr', { sessionId }, ctx)).toEqual({
      ok: true,
      value: { status: 'domain_switched', region: 'lark', nextIntervalSec: 2 }
    })

    // Save failure must preserve the QR session and completed credentials for retry (A1).
    vi.spyOn(store, 'saveApp').mockRejectedValueOnce(new Error('disk_busy'))
    const failedSave = await callMethod('bots.lark.pollQr', { sessionId }, ctx)
    expect(failedSave).toEqual({ ok: false, error: 'disk_busy' })

    // Next poll retries saveAndConnect without re-polling Feishu/Lark registration.
    const completed = await callMethod('bots.lark.pollQr', { sessionId }, ctx)
    expect(pollCalls).toBe(3)
    expect(completed).toMatchObject({
      ok: true,
      value: {
        status: 'connected',
        app: {
          appId: APP_ID_QR,
          region: 'lark',
          ownerOpenId: 'ou_owner_maya',
          ownerName: 'Maya Lin',
          tenantName: 'Northstar Labs'
        }
      }
    })
    expect(bots[0]?.larkApps).toEqual([
      expect.objectContaining({
        appId: APP_ID_QR,
        ownerName: 'Maya Lin',
        tenantName: 'Northstar Labs'
      })
    ])

    // cancelQr drops a pending session so subsequent pollQr returns expired.
    const started2 = await callMethod<{ ok: boolean; value?: { sessionId: string } }>(
      'bots.lark.startQr',
      { botId: 'bot-scout', region: 'lark' },
      ctx
    )
    const sessionId2 = started2.value!.sessionId
    expect(await callMethod('bots.lark.cancelQr', { sessionId: sessionId2 }, ctx)).toEqual({
      ok: true,
      value: undefined
    })
    expect(await callMethod('bots.lark.pollQr', { sessionId: sessionId2 }, ctx)).toEqual({
      ok: true,
      value: { status: 'expired' }
    })
  })

  it('saves no secret on manual connect for an unknown agent, an App ID another agent holds, or a malformed App ID', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    await host.start()
    bots = [makeBot(), { ...makeBot([{ appId: APP_ID_QR, region: 'feishu' }]), id: 'bot-pip' }]
    const probe = vi.spyOn(LarkRestClient.prototype, 'probeAccess')
    const connect = (botId: string, appId: string): Promise<unknown> =>
      callMethod(
        'bots.lark.connectManual',
        { botId, region: 'feishu', appId, appSecret: APP_SECRET },
        ctx
      )

    expect(await connect('bot-gone', APP_ID)).toEqual({ ok: false, error: 'bot_not_found' })
    expect(await connect('bot-scout', APP_ID_QR)).toEqual({
      ok: false,
      error: 'app_already_linked'
    })
    expect(await connect('bot-scout', 'cli_notanappid')).toEqual({
      ok: true,
      value: { status: 'auth_error', error: 'invalid_credentials' }
    })
    expect(probe).not.toHaveBeenCalled()
    expect(await store.listApps()).toEqual([])
  })

  it('connects manually with owner/org names, retries failed WS connect, protects auth_error approval, and scopes disconnect', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    await host.start()

    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'pending_admin',
      groupMsgStatus: 'pending_admin',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue({
      creatorId: 'ou_owner_maya'
    })
    vi.spyOn(LarkRestClient.prototype, 'authedGet').mockImplementation(async (path) => {
      if (path.includes('/tenant/v2/tenant/query')) {
        return { data: { tenant: { name: 'Northstar Labs' } } }
      }
      if (path.includes('/contact/v3/users/ou_owner_maya')) {
        return { data: { user: { name: 'Maya Lin' } } }
      }
      return {}
    })

    // A3: initial WS connect error does not abort setup and retries with backoff.
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const wsSpy = vi.spyOn(host.wsManager, 'connectApp')
    wsSpy.mockRejectedValueOnce(new Error('ws_blip')).mockResolvedValue(true)

    const connectRes = await callMethod(
      'bots.lark.connectManual',
      { botId: 'bot-scout', region: 'feishu', appId: APP_ID, appSecret: APP_SECRET },
      ctx
    )
    expect(connectRes).toMatchObject({
      ok: true,
      value: {
        status: 'pending_admin',
        app: {
          appId: APP_ID,
          region: 'feishu',
          ownerOpenId: 'ou_owner_maya',
          ownerName: 'Maya Lin',
          tenantName: 'Northstar Labs'
        }
      }
    })
    await vi.waitFor(() => expect(wsSpy).toHaveBeenCalledTimes(2))

    stateStore.recordSeenPerson(APP_ID, 'ou_daniel', 'Daniel Cho', 1_700_000_000_000)
    stateStore.markMessageSeen(APP_ID, 'om_first_inbound', 1_700_000_005_000)
    const stateRes = await callMethod<{
      ok: boolean
      value?: { apps: { appId: string; lastInboundMessageAt?: number }[] }
    }>('bots.lark.state', null, ctx)
    expect(stateRes.ok).toBe(true)
    expect(stateRes.value?.apps.find((entry) => entry.appId === APP_ID)?.lastInboundMessageAt).toBe(
      1_700_000_005_000
    )

    vi.spyOn(LarkRestClient.prototype, 'listChats').mockResolvedValue({ items: [], hasMore: false })
    const peopleRes = await callMethod('bots.lark.people', { appId: APP_ID, query: 'dan' }, ctx)
    expect(peopleRes).toEqual({
      ok: true,
      value: { people: [{ openId: 'ou_daniel', name: 'Daniel Cho' }] }
    })

    // checkApproval does not overwrite groupMsgStatus on auth_error.
    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValueOnce({
      status: 'auth_error',
      groupMsgStatus: 'unknown'
    })
    await callMethod('bots.lark.checkApproval', { appId: APP_ID }, ctx)
    expect((await store.getApp(APP_ID))?.groupMsgStatus).toBe('pending_admin')

    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValueOnce({
      status: 'connected',
      groupMsgStatus: 'active',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    expect(await callMethod('bots.lark.checkApproval', { appId: APP_ID }, ctx)).toEqual({
      ok: true,
      value: { status: 'connected', groupMsgStatus: 'active' }
    })

    const diagRes = await callMethod<{ ok: boolean; value?: { json: string } }>(
      'bots.lark.exportDiagnostics',
      { appId: APP_ID },
      ctx
    )
    const json = diagRes.value?.json ?? ''
    expect(json).toContain('cli_****0001')
    expect(json).not.toContain(APP_SECRET)
    expect(json).not.toContain(APP_ID)

    // disconnect rejects another botId and removes only this app's lark members on the right botId.
    expect(
      await callMethod('bots.lark.disconnect', { botId: 'bot-other', appId: APP_ID }, ctx)
    ).toEqual({ ok: false, error: 'app_not_found' })
    expect(
      await callMethod('bots.lark.disconnect', { botId: 'bot-scout', appId: APP_ID }, ctx)
    ).toEqual({ ok: true, value: undefined })
    expect(await store.getApp(APP_ID)).toBeNull()
    expect(bots[0]?.larkApps).toEqual([])
    expect(bots[0]?.members).toEqual([
      { source: 'lark', id: 'ou_priya', workspaceId: APP_ID_QR, label: 'Priya Nair' }
    ])
  })

  it('reports a failed bot-record cleanup on disconnect but tolerates a missing bot', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    await host.start()
    const update = vi.spyOn(ctx.runtime.bots, 'update')
    update.mockRejectedValueOnce(new Error('disk_busy'))
    await expect(
      callMethod('bots.lark.disconnect', { botId: 'bot-scout', appId: APP_ID_QR }, ctx)
    ).rejects.toThrow('disk_busy')
    update.mockRejectedValueOnce(new Error('bot_not_found'))
    expect(
      await callMethod('bots.lark.disconnect', { botId: 'bot-scout', appId: APP_ID_QR }, ctx)
    ).toEqual({ ok: true, value: undefined })
  })

  it('auto-mints a live pairing code when unpaired and re-mints if the router code clears', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    await host.start()

    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'active',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue(null)
    vi.spyOn(LarkRestClient.prototype, 'authedGet').mockResolvedValue({})
    vi.spyOn(host.wsManager, 'connectApp').mockResolvedValue(true)

    const connected = await callMethod<{
      ok: boolean
      value?: { status: string; pairingCode?: string }
    }>(
      'bots.lark.connectManual',
      { botId: 'bot-scout', region: 'lark', appId: APP_ID, appSecret: APP_SECRET },
      ctx
    )
    expect(connected.ok).toBe(true)
    expect(connected.value?.status).toBe('pairing_needed')
    const initialCode = connected.value?.pairingCode
    expect(initialCode).toMatch(/^\d{6}$/)
    expect(host.router.getActivePairingCode(APP_ID)).toBe(initialCode)

    // Simulating expiry/restart clearing router memory: bots.lark.state mints a fresh active code.
    host.router.clearPairingCode(APP_ID)
    const refreshed = await callMethod<{
      ok: boolean
      value?: { apps: { appId: string; pairingCode?: string }[] }
    }>('bots.lark.state', null, ctx)
    const liveCode = refreshed.value?.apps.find((entry) => entry.appId === APP_ID)?.pairingCode
    expect(liveCode).toMatch(/^\d{6}$/)
    expect(host.router.getActivePairingCode(APP_ID)).toBe(liveCode)

    // P1 #3: workspace-level bots.lark.cliStatus must NEVER expose pairingCode (key or value).
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: add assertEnabled for cliStatus caller check
    ;(ctx.runtime.bots as unknown as { assertEnabled: () => void }).assertEnabled = () => {}
    const cliStatus = await callMethod<{
      ok: boolean
      value?: { apps: { appId: string; pendingPairing: boolean }[] }
    }>('bots.lark.cliStatus', { bot: 'bot-scout' }, ctx)
    expect(cliStatus.ok).toBe(true)
    expect(cliStatus.value?.apps[0]?.pendingPairing).toBe(true)
    const serialized = JSON.stringify(cliStatus)
    expect(serialized).not.toContain('pairingCode')
    expect(serialized).not.toContain(liveCode!)
  })

  it('awaits ensureLarkHost during startup instead of failing bots.lark.state with lark_off', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    let resolveHost!: (service: LarkHostService | null) => void
    const pendingHost = new Promise<LarkHostService | null>((resolve) => {
      resolveHost = resolve
    })
    const ensureLarkHost = vi.fn(() => pendingHost)
    const bootingRuntime: {
      larkHost: LarkHostService | null
      ensureLarkHost: typeof ensureLarkHost
      bots: typeof ctx.runtime.bots
    } = {
      larkHost: null,
      ensureLarkHost,
      bots: ctx.runtime.bots
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext simulating unmounted larkHost during async boot
    const bootingCtx = { runtime: bootingRuntime } as unknown as RpcContext

    const statePromise = callMethod<{ ok: boolean; value?: { apps: unknown[] } }>(
      'bots.lark.state',
      null,
      bootingCtx
    )
    expect(ensureLarkHost).toHaveBeenCalledTimes(1)

    await host.start()
    bootingCtx.runtime.larkHost = host
    resolveHost(host)

    expect(await statePromise).toEqual({ ok: true, value: { apps: [] } })
  })

  it('enforces accounts-admin owner-only permissions on setAutoReplyChats/listChats, persists normalized chatIds, updates live router cache, and exposes read-only CLI fields', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    const setMethod = BOT_LARK_METHODS.find((m) => m.name === 'bots.lark.setAutoReplyChats')
    const listMethod = BOT_LARK_METHODS.find((m) => m.name === 'bots.lark.listChats')
    expect(setMethod).toMatchObject({ permission: 'accounts-admin', share: 'not-shared' })
    expect(listMethod).toMatchObject({ permission: 'accounts-admin', share: 'not-shared' })

    await host.start()
    expect(
      await callMethod('bots.lark.setAutoReplyChats', { appId: APP_ID, chatIds: ['oc_1'] }, ctx)
    ).toEqual({ ok: false, error: 'app_not_found' })
    expect(await callMethod('bots.lark.listChats', { appId: APP_ID }, ctx)).toEqual({
      ok: false,
      error: 'app_not_found'
    })

    const saved = await store.saveApp({
      appId: APP_ID,
      appSecret: APP_SECRET,
      region: 'feishu',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_maya',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      groupMsgStatus: 'active'
    })
    bots = [makeBot([{ appId: APP_ID, region: 'feishu' }])]
    await host.connectApp(saved)

    const setRes = await callMethod(
      'bots.lark.setAutoReplyChats',
      { appId: APP_ID, chatIds: [' oc_topic_1 ', '', 'oc_topic_2', 'oc_topic_1'] },
      ctx
    )
    expect(setRes).toEqual({
      ok: true,
      value: { appId: APP_ID, autoReplyChatIds: ['oc_topic_1', 'oc_topic_2'] }
    })

    // Persisted in credential store without losing appSecret and reflected in bots.lark.state.
    const reloaded = await store.getApp(APP_ID)
    expect(reloaded?.autoReplyChatIds).toEqual(['oc_topic_1', 'oc_topic_2'])
    expect(reloaded?.appSecret).toBe(APP_SECRET)

    const stateRes = await callMethod<{
      ok: boolean
      value?: { apps: { appId: string; autoReplyChatIds: string[] }[] }
    }>('bots.lark.state', null, ctx)
    expect(stateRes.value?.apps[0]?.autoReplyChatIds).toEqual(['oc_topic_1', 'oc_topic_2'])
    expect(JSON.stringify(stateRes)).not.toContain(APP_SECRET)

    // Router immediately sees updated autoReplyChatIds via refreshed appsCache.
    const dispatchSpy = vi.spyOn(host.bridge, 'dispatchInbound').mockResolvedValue(undefined)
    await host.router.handleMessage({
      appId: APP_ID,
      messageId: 'om_live_auto',
      chatId: 'oc_topic_1',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'live check' }),
      senderOpenId: 'ou_owner_maya',
      senderType: 'user',
      mentions: []
    })
    expect(dispatchSpy).toHaveBeenCalledTimes(1)

    // listChats paginates and returns joined chats; CLI status/chats expose read-only fields.
    vi.spyOn(LarkRestClient.prototype, 'listChats')
      .mockResolvedValueOnce({
        items: [{ chatId: 'oc_topic_1', name: 'Alerts Topic' }],
        hasMore: true,
        pageToken: 'p2'
      })
      .mockResolvedValueOnce({
        items: [{ chatId: 'oc_normal', name: 'Random Chat' }],
        hasMore: false
      })
    expect(await callMethod('bots.lark.listChats', { appId: APP_ID }, ctx)).toEqual({
      ok: true,
      value: {
        chats: [
          { chatId: 'oc_topic_1', name: 'Alerts Topic' },
          { chatId: 'oc_normal', name: 'Random Chat' }
        ]
      }
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: add assertEnabled for cliStatus/cliChats caller check
    ;(ctx.runtime.bots as unknown as { assertEnabled: () => void }).assertEnabled = () => {}
    const cliStatus = await callMethod<{
      ok: boolean
      value?: { apps: { appId: string; autoReplyChatIds: string[] }[] }
    }>('bots.lark.cliStatus', { bot: 'bot-scout' }, ctx)
    expect(cliStatus.value?.apps[0]?.autoReplyChatIds).toEqual(['oc_topic_1', 'oc_topic_2'])

    vi.spyOn(LarkRestClient.prototype, 'listChats').mockResolvedValueOnce({
      items: [
        { chatId: 'oc_topic_1', name: 'Alerts Topic' },
        { chatId: 'oc_normal', name: 'Random Chat' }
      ],
      hasMore: false
    })
    const cliChats = await callMethod<{
      ok: boolean
      value?: { chats: { chatId: string; autoReply: boolean }[] }
    }>('bots.lark.cliChats', { bot: 'bot-scout' }, ctx)
    expect(cliChats.value?.chats).toEqual([
      expect.objectContaining({ chatId: 'oc_topic_1', autoReply: true }),
      expect.objectContaining({ chatId: 'oc_normal', autoReply: false })
    ])

    // listChats gracefully returns ok:false when Feishu REST call fails.
    vi.spyOn(LarkRestClient.prototype, 'listChats').mockRejectedValueOnce(new Error('network_err'))
    expect(await callMethod('bots.lark.listChats', { appId: APP_ID }, ctx)).toEqual({
      ok: false,
      error: 'network_err'
    })
  })

  it('P1 #9: preserves autoReplyChatIds on disk and in live router cache when setAutoReplyChats interleaves with reconnect network calls, bot update, and WS retry', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    await host.start()

    const initial = await store.saveApp({
      appId: APP_ID,
      appSecret: APP_SECRET,
      region: 'feishu',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_maya',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      groupMsgStatus: 'active',
      autoReplyChatIds: ['oc_old']
    })
    bots = [makeBot([{ appId: APP_ID, region: 'feishu' }])]
    await host.connectApp(initial)

    vi.spyOn(LarkRestClient.prototype, 'probeAccess').mockResolvedValue({
      status: 'connected',
      groupMsgStatus: 'active',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    vi.spyOn(LarkRestClient.prototype, 'getApplicationCreator').mockResolvedValue({
      creatorId: 'ou_owner_maya'
    })

    // Window 1: pause during authedGet (after reconnect started, before saveAppPreservingSettings).
    let releaseTenantLookup!: () => void
    let enteredTenantLookup!: () => void
    const tenantEntered = new Promise<void>((r) => {
      enteredTenantLookup = r
    })
    const tenantGate = new Promise<void>((r) => {
      releaseTenantLookup = r
    })
    vi.spyOn(LarkRestClient.prototype, 'authedGet').mockImplementation(async (path) => {
      if (path.includes('/tenant/v2/tenant/query')) {
        enteredTenantLookup()
        await tenantGate
        return { data: { tenant: { name: 'Northstar Labs' } } }
      }
      return { data: { user: { name: 'Maya Lin' } } }
    })

    // Window 2: pause during ctx.runtime.bots.update (after saveAppPreservingSettings, before connectApp).
    let releaseBotUpdate!: () => void
    let enteredBotUpdate!: () => void
    const botUpdateEntered = new Promise<void>((r) => {
      enteredBotUpdate = r
    })
    const botUpdateGate = new Promise<void>((r) => {
      releaseBotUpdate = r
    })
    const origUpdate = ctx.runtime.bots.update
    vi.spyOn(ctx.runtime.bots, 'update').mockImplementation(async (id, updater) => {
      enteredBotUpdate()
      await botUpdateGate
      return origUpdate(id, updater)
    })

    // Window 3: fail first WS connect so retry runs later after another setAutoReplyChats update.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const wsSpy = vi.spyOn(host.wsManager, 'connectApp')
    wsSpy.mockRejectedValueOnce(new Error('ws_transient')).mockResolvedValue(true)

    const reconnectPromise = callMethod(
      'bots.lark.connectManual',
      { botId: 'bot-scout', region: 'feishu', appId: APP_ID, appSecret: APP_SECRET },
      ctx
    )

    // Interleave during Window 1 -> save ['oc_win1'].
    await tenantEntered
    await callMethod('bots.lark.setAutoReplyChats', { appId: APP_ID, chatIds: ['oc_win1'] }, ctx)
    releaseTenantLookup()

    // Interleave during Window 2 -> save ['oc_win2'] after disk write but before connectApp publishes cache.
    await botUpdateEntered
    expect((await store.getApp(APP_ID))?.autoReplyChatIds).toEqual(['oc_win1'])
    await callMethod('bots.lark.setAutoReplyChats', { appId: APP_ID, chatIds: ['oc_win2'] }, ctx)
    releaseBotUpdate()

    await reconnectPromise
    // Interleave during Window 3 (before retry fires) -> save ['oc_win3'].
    await callMethod('bots.lark.setAutoReplyChats', { appId: APP_ID, chatIds: ['oc_win3'] }, ctx)
    await vi.waitFor(() => expect(wsSpy).toHaveBeenCalledTimes(2))

    // Disk AND live router cache must BOTH hold ['oc_win3'] (never rolled back to oc_old/oc_win1/oc_win2).
    expect((await store.getApp(APP_ID))?.autoReplyChatIds).toEqual(['oc_win3'])
    const dispatchSpy = vi.spyOn(host.bridge, 'dispatchInbound').mockResolvedValue(undefined)
    await host.router.handleMessage({
      appId: APP_ID,
      messageId: 'om_after_race_old',
      chatId: 'oc_old',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'old chat must not auto-reply' }),
      senderOpenId: 'ou_owner_maya',
      senderType: 'user',
      mentions: []
    })
    await host.router.handleMessage({
      appId: APP_ID,
      messageId: 'om_after_race_new',
      chatId: 'oc_win3',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'new chat must auto-reply' }),
      senderOpenId: 'ou_owner_maya',
      senderType: 'user',
      mentions: []
    })
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(dispatchSpy.mock.calls[0]?.[0].event.chatId).toBe('oc_win3')
    warn.mockRestore()
  })

  it('R2 P1 #1: aborts an in-flight reconnect when bots.lark.disconnect removes the app concurrently (no stored app, no WS, no REST client)', async () => {
    process.env.ORCA_TEST_LARK_CONNECTOR = '1'
    await host.start()

    const saved = await store.saveApp({
      appId: APP_ID,
      appSecret: APP_SECRET,
      region: 'feishu',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_maya',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      groupMsgStatus: 'active',
      autoReplyChatIds: ['oc_topic_1']
    })
    bots = [makeBot([{ appId: APP_ID, region: 'feishu' }])]

    // Pause connectApp's getApp read while bots.lark.disconnect completes teardown + deleteCredentials.
    let enteredConnectGetApp!: () => void
    const connectGetAppEntered = new Promise<void>((r) => {
      enteredConnectGetApp = r
    })
    let releaseConnectGetApp!: () => void
    const connectGetAppGate = new Promise<void>((r) => {
      releaseConnectGetApp = r
    })
    const origGetApp = store.getApp.bind(store)
    let firstGetApp = true
    vi.spyOn(store, 'getApp').mockImplementation(async (id: string) => {
      if (id === APP_ID && firstGetApp) {
        firstGetApp = false
        enteredConnectGetApp()
        await connectGetAppGate
      }
      return origGetApp(id)
    })

    const wsConnectSpy = vi.spyOn(host.wsManager, 'connectApp').mockResolvedValue(true)
    const connectPromise = host.connectAppWithRetry(saved)
    await connectGetAppEntered

    // Disconnect runs concurrently while connectApp is awaiting credentialStore.getApp.
    const disconnectPromise = callMethod(
      'bots.lark.disconnect',
      { botId: 'bot-scout', appId: APP_ID },
      ctx
    )
    releaseConnectGetApp()

    const [connectResult, disconnectResult] = await Promise.all([connectPromise, disconnectPromise])
    expect(connectResult).toBe(false)
    expect(disconnectResult).toEqual({ ok: true, value: undefined })

    // Storage has no App, WS never connected, runtime has no REST client, and router drops inbound messages.
    expect(await store.getApp(APP_ID)).toBeNull()
    expect(wsConnectSpy).not.toHaveBeenCalled()
    expect(host.getRestClient(APP_ID)).toBeNull()
    const dispatchSpy = vi.spyOn(host.bridge, 'dispatchInbound').mockResolvedValue(undefined)
    await host.router.handleMessage({
      appId: APP_ID,
      messageId: 'om_after_disconnect',
      chatId: 'oc_topic_1',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'must not route after disconnect' }),
      senderOpenId: 'ou_owner_maya',
      senderType: 'user',
      mentions: []
    })
    expect(dispatchSpy).not.toHaveBeenCalled()
  })
})
