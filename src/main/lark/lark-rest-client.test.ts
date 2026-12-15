import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LarkApiError, LarkRestClient } from './lark-rest-client'

type RouteHandler = (req: IncomingMessage, body: string, res: ServerResponse) => void

async function startMockServer(handler: RouteHandler): Promise<{
  baseUrl: string
  close: () => Promise<void>
}> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf-8'), res))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP address')
  }
  const { port } = address satisfies AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())))
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  headers: Record<string, string> = {}
): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  res.end(JSON.stringify(payload))
}

describe('LarkRestClient', () => {
  const closers: (() => Promise<void>)[] = []

  afterEach(async () => {
    for (const close of closers.splice(0)) {
      await close()
    }
  })

  it('refreshes tenant_access_token proactively and retries once on expired token code 99991663', async () => {
    let tokenCalls = 0
    let botInfoCalls = 0
    let nowMs = 1_000_000

    const server = await startMockServer((req, _body, res) => {
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        tokenCalls += 1
        sendJson(res, 200, { code: 0, tenant_access_token: `tok_${tokenCalls}`, expire: 100 })
        return
      }
      if (req.url === '/open-apis/bot/v3/info') {
        botInfoCalls += 1
        const auth = req.headers.authorization
        if (botInfoCalls === 2 && auth === 'Bearer tok_1') {
          sendJson(res, 200, { code: 99991663, msg: 'tenant_access_token expired' })
          return
        }
        sendJson(res, 200, {
          code: 0,
          bot: { open_id: 'ou_bot_scout', app_name: 'Scout', activate_status: 2 }
        })
        return
      }
      sendJson(res, 404, { code: 404, msg: 'not found' })
    })
    closers.push(server.close)

    const client = new LarkRestClient({
      appId: 'cli_testapp00000001',
      appSecret: 'sec_test_1',
      region: 'lark',
      baseUrl: server.baseUrl,
      now: () => nowMs,
      sleep: async () => {}
    })

    const first = await client.getBotInfo()
    expect(first).toEqual({ openId: 'ou_bot_scout', appName: 'Scout', activateStatus: 2 })
    expect(tokenCalls).toBe(1)

    // Still cached before proactive refresh lead, but server rejects with 99991663 -> auto refreshes.
    const second = await client.getBotInfo()
    expect(second.openId).toBe('ou_bot_scout')
    expect(tokenCalls).toBe(2)

    // Advance past 80s proactive refresh window -> refreshes without failing first.
    nowMs += 85_000
    await client.getBotInfo()
    expect(tokenCalls).toBe(3)
  })

  it('backs off using x-ogw-ratelimit-reset on HTTP 429 / code 99991400 and preserves uuid idempotency', async () => {
    const sleeps: number[] = []
    const seenUuids: string[] = []
    let sendCalls = 0

    const server = await startMockServer((req, body, res) => {
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        sendJson(res, 200, { code: 0, tenant_access_token: 'tok_rl', expire: 7200 })
        return
      }
      if (req.url?.startsWith('/open-apis/im/v1/messages?receive_id_type=chat_id')) {
        sendCalls += 1
        const parsed: unknown = JSON.parse(body)
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          'uuid' in parsed &&
          typeof parsed.uuid === 'string'
        ) {
          seenUuids.push(parsed.uuid)
        }
        if (sendCalls === 1) {
          sendJson(
            res,
            429,
            { code: 99991400, msg: 'rate limited' },
            { 'x-ogw-ratelimit-reset': '2' }
          )
          return
        }
        sendJson(res, 200, { code: 0, data: { message_id: 'om_sent_1', chat_id: 'oc_1' } })
        return
      }
      sendJson(res, 404, { code: 404, msg: 'not found' })
    })
    closers.push(server.close)

    const client = new LarkRestClient({
      appId: 'cli_testapp00000001',
      appSecret: 'sec_test_1',
      region: 'feishu',
      baseUrl: server.baseUrl,
      sleep: async (ms) => {
        sleeps.push(ms)
      }
    })

    const sent = await client.sendMessage({
      receiveIdType: 'chat_id',
      receiveId: 'oc_1',
      msgType: 'text',
      content: JSON.stringify({ text: 'hello' }),
      uuid: 'idemp-key-1'
    })
    expect(sent.messageId).toBe('om_sent_1')
    expect(sleeps).toEqual([2_000])
    expect(seenUuids).toEqual(['idemp-key-1', 'idemp-key-1'])
    expect(client.lastErrors()).toHaveLength(1)
    expect(client.lastErrors()[0]).toMatchObject({ httpStatus: 429, code: 99991400 })
  })

  it('retries a rate-limited token fetch and reuses the token afterwards', async () => {
    let tokenCalls = 0
    const server = await startMockServer((req, _body, res) => {
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        tokenCalls += 1
        if (tokenCalls === 1) {
          sendJson(res, 429, { code: 99991400, msg: 'rate limited' })
          return
        }
        sendJson(res, 200, { code: 0, tenant_access_token: 'tok_rl2', expire: 7200 })
        return
      }
      sendJson(res, 200, { code: 0, bot: { open_id: 'ou_b', activate_status: 2 } })
    })
    closers.push(server.close)
    const client = new LarkRestClient({
      appId: 'cli_testapp00000001',
      appSecret: 'sec_test_1',
      region: 'feishu',
      baseUrl: server.baseUrl,
      sleep: async () => {}
    })
    await client.getBotInfo()
    await client.getBotInfo()
    expect(tokenCalls).toBe(2)
  })

  it('classifies pending admin approval vs connected vs auth error in probeAccess', async () => {
    let mode: 'connected' | 'pending_scope' | 'inactive_bot' | 'auth_error' | 'list_auth_error' =
      'connected'

    const server = await startMockServer((req, _body, res) => {
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        if (mode === 'auth_error') {
          sendJson(res, 401, { code: 10014, msg: 'invalid app_secret' })
          return
        }
        sendJson(res, 200, { code: 0, tenant_access_token: 'tok_probe', expire: 7200 })
        return
      }
      if (req.url === '/open-apis/bot/v3/info') {
        sendJson(res, 200, {
          code: 0,
          bot: {
            open_id: 'ou_bot_probe',
            app_name: 'Scout',
            activate_status: mode === 'inactive_bot' ? 1 : 2
          }
        })
        return
      }
      if (req.url?.startsWith('/open-apis/im/v1/chats')) {
        sendJson(res, 200, {
          code: 0,
          data: { items: [{ chat_id: 'oc_group_1', name: 'Eng' }], has_more: false }
        })
        return
      }
      if (req.url?.startsWith('/open-apis/im/v1/messages')) {
        if (mode === 'list_auth_error') {
          sendJson(res, 401, { code: 10014, msg: 'invalid token' })
          return
        }
        if (mode === 'pending_scope') {
          sendJson(res, 403, { code: 99991672, msg: 'Access denied: missing im:message.group_msg' })
          return
        }
        sendJson(res, 200, { code: 0, data: { items: [], has_more: false } })
        return
      }
      sendJson(res, 404, { code: 404, msg: 'not found' })
    })
    closers.push(server.close)

    const makeClient = () =>
      new LarkRestClient({
        appId: 'cli_testapp00000001',
        appSecret: 'sec_test_1',
        region: 'lark',
        baseUrl: server.baseUrl,
        sleep: async () => {}
      })

    mode = 'connected'
    expect(await makeClient().probeAccess()).toEqual({
      status: 'connected',
      botOpenId: 'ou_bot_probe',
      botName: 'Scout',
      groupMsgStatus: 'active'
    })

    mode = 'pending_scope'
    expect(await makeClient().probeAccess()).toMatchObject({
      status: 'pending_admin',
      groupMsgStatus: 'pending_admin',
      errorCode: 99991672
    })

    mode = 'inactive_bot'
    expect(await makeClient().probeAccess()).toMatchObject({
      status: 'pending_admin',
      groupMsgStatus: 'pending_admin'
    })

    mode = 'list_auth_error'
    expect(await makeClient().probeAccess()).toMatchObject({
      status: 'auth_error',
      botOpenId: 'ou_bot_probe',
      errorCode: 10014
    })

    mode = 'auth_error'
    expect(await makeClient().probeAccess()).toMatchObject({
      status: 'auth_error',
      errorCode: 10014
    })
  })

  it('supports replyInThread, patchCardMessage, deleteMessage, and uploadFile', async () => {
    const calls: string[] = []
    const server = await startMockServer((req, body, res) => {
      calls.push(`${req.method} ${req.url}`)
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        sendJson(res, 200, { code: 0, tenant_access_token: 'tok_ops', expire: 7200 })
        return
      }
      if (req.url === '/open-apis/im/v1/messages/om_root/reply' && req.method === 'POST') {
        const parsed: unknown = JSON.parse(body)
        expect(parsed).toMatchObject({ reply_in_thread: true })
        sendJson(res, 200, {
          code: 0,
          data: { message_id: 'om_reply_1', thread_id: 'omt_thread_1', root_id: 'om_root' }
        })
        return
      }
      if (req.url === '/open-apis/im/v1/messages/om_reply_1' && req.method === 'PATCH') {
        sendJson(res, 200, { code: 0 })
        return
      }
      if (req.url === '/open-apis/im/v1/messages/om_reply_1' && req.method === 'DELETE') {
        sendJson(res, 200, { code: 0 })
        return
      }
      if (req.url === '/open-apis/im/v1/files' && req.method === 'POST') {
        expect(body).toContain('reply.md')
        sendJson(res, 200, { code: 0, data: { file_key: 'file_v2_abc' } })
        return
      }
      if (req.url === '/open-apis/im/v1/images' && req.method === 'POST') {
        expect(body).toContain('name="image_type"')
        expect(body).toContain('message')
        expect(body).toContain('shot.png')
        sendJson(res, 200, { code: 0, data: { image_key: 'img_v3_xyz' } })
        return
      }
      sendJson(res, 404, { code: 404, msg: 'not found' })
    })
    closers.push(server.close)

    const client = new LarkRestClient({
      appId: 'cli_testapp00000001',
      appSecret: 'sec_test_1',
      region: 'lark',
      baseUrl: server.baseUrl
    })

    const reply = await client.replyMessage({
      messageId: 'om_root',
      msgType: 'interactive',
      content: { schema: '2.0' },
      replyInThread: true
    })
    expect(reply).toEqual({
      messageId: 'om_reply_1',
      threadId: 'omt_thread_1',
      rootId: 'om_root',
      chatId: undefined
    })

    await client.patchCardMessage('om_reply_1', { schema: '2.0' })
    await client.deleteMessage('om_reply_1')
    const uploaded = await client.uploadFile({
      fileName: 'reply.md',
      fileType: 'stream',
      bytes: Buffer.from('# Long response\n', 'utf-8')
    })
    expect(uploaded.fileKey).toBe('file_v2_abc')
    const uploadedImg = await client.uploadImage({
      fileName: 'shot.png',
      bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    })
    expect(uploadedImg.imageKey).toBe('img_v3_xyz')
    await expect(client.deleteMessage('om_missing')).rejects.toBeInstanceOf(LarkApiError)
    expect(calls).toContain('POST /open-apis/im/v1/images')
    expect(calls).toContain('PATCH /open-apis/im/v1/messages/om_reply_1')
    expect(calls).toContain('DELETE /open-apis/im/v1/messages/om_reply_1')
  })

  it('serializes sort_type=ByCreateTimeDesc in listMessages and fetches message/chat metadata via getMessage/getChatInfo (P1 #2, #13)', async () => {
    const requestedUrls: string[] = []
    const server = await startMockServer((req, _body, res) => {
      requestedUrls.push(`${req.method} ${req.url}`)
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        sendJson(res, 200, { code: 0, tenant_access_token: 'tok_meta', expire: 7200 })
        return
      }
      if (req.url?.startsWith('/open-apis/im/v1/messages?')) {
        sendJson(res, 200, {
          code: 0,
          data: {
            has_more: false,
            items: [
              {
                message_id: 'om_newest',
                chat_id: 'oc_1',
                msg_type: 'text',
                create_time: '2000',
                body: { content: '{"text":"newer"}' }
              },
              {
                message_id: 'om_older',
                chat_id: 'oc_1',
                msg_type: 'text',
                create_time: '1000',
                body: { content: '{"text":"older"}' }
              }
            ]
          }
        })
        return
      }
      if (req.url === '/open-apis/im/v1/messages/om_target') {
        sendJson(res, 200, {
          code: 0,
          data: {
            items: [
              {
                message_id: 'om_target',
                chat_id: 'oc_real_chat',
                thread_id: 'omt_real',
                msg_type: 'text'
              }
            ]
          }
        })
        return
      }
      if (req.url === '/open-apis/im/v1/chats/oc_real_chat?user_id_type=open_id') {
        sendJson(res, 200, {
          code: 0,
          data: { chat_id: 'oc_real_chat', chat_mode: 'group', name: 'Real Group' }
        })
        return
      }
      sendJson(res, 404, { code: 404, msg: 'not found' })
    })
    closers.push(server.close)

    const client = new LarkRestClient({
      appId: 'cli_testapp00000001',
      appSecret: 'sec_test_1',
      region: 'feishu',
      baseUrl: server.baseUrl
    })

    const listed = await client.listMessages({
      containerId: 'oc_1',
      containerIdType: 'chat',
      pageSize: 10,
      sortType: 'ByCreateTimeDesc'
    })
    expect(listed.items.map((m) => m.messageId)).toEqual(['om_newest', 'om_older'])
    expect(requestedUrls.some((url) => url.includes('sort_type=ByCreateTimeDesc'))).toBe(true)

    const msg = await client.getMessage('om_target')
    expect(msg).toMatchObject({
      messageId: 'om_target',
      chatId: 'oc_real_chat',
      threadId: 'omt_real'
    })
    const chatInfo = await client.getChatInfo('oc_real_chat')
    expect(chatInfo).toMatchObject({
      chatId: 'oc_real_chat',
      chatMode: 'group',
      name: 'Real Group'
    })
  })

  it('aborts 429 retry wait immediately on signal and bounds oversized non-2xx error bodies (P1 #10)', async () => {
    let canceled = false
    let pulls = 0
    const hugeErrorBody = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1
        if (pulls > 200) {
          controller.close()
          return
        }
        controller.enqueue(new Uint8Array(8 * 1024).fill(0x78))
      },
      cancel() {
        canceled = true
      }
    })
    let mode: 'huge-500' | '429' = 'huge-500'
    let markSaw429!: () => void
    const saw429 = new Promise<void>((resolve) => {
      markSaw429 = resolve
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implementing the fetch call signature only.
    const fetchImpl = (async (input: string | URL | Request) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/tenant_access_token/internal')) {
        return new Response(
          JSON.stringify({ code: 0, tenant_access_token: 'tok_1', expire: 7200 }),
          {
            status: 200
          }
        )
      }
      if (mode === 'huge-500') {
        return new Response(hugeErrorBody, { status: 500 })
      }
      markSaw429()
      return new Response(JSON.stringify({ code: 99991400, msg: 'rate limited' }), {
        status: 429,
        headers: { 'Retry-After': '30' }
      })
    }) as typeof fetch

    const client = new LarkRestClient({
      appId: 'cli_testapp00000001',
      appSecret: 'sec_test_1',
      region: 'feishu',
      baseUrl: 'https://lark.test',
      fetchImpl
    })

    await expect(
      client.downloadMessageResource({ messageId: 'om_1', fileKey: 'fk_1', type: 'file' })
    ).rejects.toBeInstanceOf(LarkApiError)
    expect(canceled).toBe(true)
    expect(pulls).toBeLessThan(20)

    mode = '429'
    vi.useFakeTimers()
    try {
      const ac = new AbortController()
      const pending = client.downloadMessageResource({
        messageId: 'om_2',
        fileKey: 'fk_2',
        type: 'file',
        signal: ac.signal
      })
      const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      await saw429
      // Flush microtasks so executeWithAuthRetry enters the 30s 429 sleep, then abort without advancing fake timers.
      await Promise.resolve()
      await Promise.resolve()
      ac.abort()
      await assertion
    } finally {
      vi.useRealTimers()
    }
  })

  it('fetches multi-item merge_forward payloads via getMessageItems and returns the first item via getMessage', async () => {
    const server = await startMockServer((req, _body, res) => {
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        sendJson(res, 200, { code: 0, tenant_access_token: 'tok_msg', expire: 7200 })
        return
      }
      if (req.url === '/open-apis/im/v1/messages/om_mf_1') {
        sendJson(res, 200, {
          code: 0,
          data: {
            items: [
              {
                message_id: 'om_mf_1',
                msg_type: 'merge_forward',
                body: { content: 'Merged and Forwarded Message' }
              },
              {
                message_id: 'om_sub_1',
                upper_message_id: 'om_mf_1',
                msg_type: 'text',
                create_time: '1700000001000',
                sender: { id: 'ou_alice', sender_type: 'user' },
                body: { content: JSON.stringify({ text: 'hello' }) },
                mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: 'Scout' }]
              }
            ]
          }
        })
        return
      }
      sendJson(res, 404, { code: 404, msg: 'not found' })
    })
    closers.push(server.close)
    const client = new LarkRestClient({
      appId: 'cli_testapp00000001',
      appSecret: 'sec_test_1',
      region: 'feishu',
      baseUrl: server.baseUrl,
      sleep: async () => {}
    })

    const items = await client.getMessageItems('om_mf_1')
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ messageId: 'om_mf_1', msgType: 'merge_forward' })
    expect(items[1]).toMatchObject({
      messageId: 'om_sub_1',
      upperMessageId: 'om_mf_1',
      senderId: 'ou_alice',
      mentions: [{ key: '@_user_1', openId: 'ou_bot', name: 'Scout' }]
    })
    const single = await client.getMessage('om_mf_1')
    expect(single?.messageId).toBe('om_mf_1')
  })
})
