// Target parsing, emoji alias normalization, and app/client resolution for Feishu/Lark outbound calls.
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../shared/bot-types'
import type { LarkAppRuntimeState, LarkHostService } from './lark-host-service'
import { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'

const NATIVE_UPPERCASE_EMOJI = /^[A-Z][A-Z0-9_]*$/

const LARK_EMOJI_ALIASES: Readonly<Record<string, string>> = {
  thumbsup: 'THUMBSUP',
  '+1': 'THUMBSUP',
  like: 'THUMBSUP',
  thumbsdown: 'THUMBSDOWN',
  '-1': 'THUMBSDOWN',
  eyes: 'OnIt',
  white_check_mark: 'DONE',
  heavy_check_mark: 'DONE',
  check: 'DONE',
  done: 'DONE',
  ok: 'OK',
  ok_hand: 'OK',
  heart: 'HEART',
  red_heart: 'HEART',
  fire: 'FIRE',
  tada: 'PARTY',
  party: 'PARTY',
  clap: 'APPLAUSE',
  applause: 'APPLAUSE',
  smile: 'SMILE',
  slightly_smiling_face: 'SMILE',
  thinking: 'THINKING',
  thinking_face: 'THINKING',
  pray: 'THANKS',
  thanks: 'THANKS',
  laughing: 'LAUGH',
  joy: 'LAUGH',
  cry: 'CRY',
  sob: 'CRY',
  angry: 'ANGRY',
  fist_bump: 'FISTBUMP',
  punch: 'FISTBUMP'
}

export type ParsedLarkTarget =
  | { kind: 'owner'; appId?: string }
  | { kind: 'chat'; chatId: string; appId?: string }
  | { kind: 'thread'; threadId: string; appId?: string }
  | { kind: 'open_id'; openId: string; appId?: string }

export type ResolvedLarkDestination =
  | { kind: 'open_id'; receiveIdType: 'open_id'; receiveId: string; label: string }
  | { kind: 'chat'; receiveIdType: 'chat_id'; receiveId: string; chatId: string; label: string }
  | {
      kind: 'thread'
      receiveIdType: 'reply'
      receiveId: string
      chatId: string
      threadId: string
      replyToMessageId: string
      /** True when a thread container was explicitly requested and must never silently degrade to group chat. */
      strictThread?: boolean
      label: string
    }

export function normalizeLarkEmoji(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new Error('Emoji cannot be blank.')
  }
  if (NATIVE_UPPERCASE_EMOJI.test(trimmed)) {
    return trimmed
  }
  const unwrapped =
    trimmed.startsWith(':') && trimmed.endsWith(':') && trimmed.length > 2
      ? trimmed.slice(1, -1).trim()
      : trimmed
  if (!unwrapped) {
    throw new Error('Emoji cannot be blank.')
  }
  return LARK_EMOJI_ALIASES[unwrapped.toLowerCase()] ?? unwrapped
}

export function parseLarkMessageRef(
  ref: string
): { appId: string; chatId: string; messageId: string } | null {
  const parts = ref.split(':')
  if (parts.length !== 4 || parts[0] !== 'lark') {
    return null
  }
  const [, appId, chatId, messageId] = parts
  return appId && chatId && messageId ? { appId, chatId, messageId } : null
}

export function parseLarkTargetInput(rawTarget: string, explicitAppId?: string): ParsedLarkTarget {
  const trimmed = rawTarget.trim()
  if (!trimmed) {
    throw new Error('Missing Feishu / Lark target.')
  }
  let target = trimmed
  let embeddedAppId: string | undefined
  if (target.startsWith('lark:')) {
    const rest = target.slice('lark:'.length)
    const idx = rest.indexOf(':')
    if (idx > 0 && rest.startsWith('cli_')) {
      embeddedAppId = rest.slice(0, idx)
      target = rest.slice(idx + 1)
    } else {
      target = rest
    }
  } else if (target.startsWith('cli_')) {
    const idx = target.indexOf(':')
    if (idx > 0 && idx < target.length - 1) {
      embeddedAppId = target.slice(0, idx)
      target = target.slice(idx + 1)
    }
  }
  if (explicitAppId && embeddedAppId && explicitAppId !== embeddedAppId) {
    throw new Error(
      `Conflicting Lark app IDs: target specifies "${embeddedAppId}" but --app is "${explicitAppId}".`
    )
  }
  const appId = explicitAppId ?? embeddedAppId
  if (target === 'owner') {
    return { kind: 'owner', ...(appId ? { appId } : {}) }
  }
  if (target.startsWith('oc_')) {
    return { kind: 'chat', chatId: target, ...(appId ? { appId } : {}) }
  }
  if (target.startsWith('omt_')) {
    return { kind: 'thread', threadId: target, ...(appId ? { appId } : {}) }
  }
  if (target.startsWith('ou_')) {
    return { kind: 'open_id', openId: target, ...(appId ? { appId } : {}) }
  }
  throw new Error(
    `Invalid Feishu / Lark target "${rawTarget}". Use owner, oc_<chatId>, omt_<threadId>, or an authorized ou_<openId>.`
  )
}

export type LarkAppLookupHost = Pick<LarkHostService, 'listAppStates' | 'getRestClient'> & {
  credentialStore: Pick<LarkHostService['credentialStore'], 'getApp'>
}

export async function resolveLarkAppAndClient(
  host: LarkAppLookupHost,
  bot: Pick<Bot, 'id' | 'name'>,
  requestedAppId?: string
): Promise<{ app: LarkAppRuntimeState; client: LarkRestClient }> {
  const apps = await host.listAppStates(bot.id)
  if (apps.length === 0) {
    throw new Error(`Bot "${bot.name}" has no Feishu / Lark app connected.`)
  }
  let app: LarkAppRuntimeState | undefined
  if (requestedAppId) {
    app = apps.find((entry) => entry.appId === requestedAppId)
    if (!app) {
      throw new Error(`Feishu / Lark app "${requestedAppId}" is not linked to bot "${bot.name}".`)
    }
  } else if (apps.length === 1) {
    app = apps[0]
  } else {
    const ids = apps.map((entry) => entry.appId).join(', ')
    throw new Error(
      `Bot "${bot.name}" has multiple Feishu / Lark apps (${ids}). Pass --app <appId> or prefix <appId>:<target>.`
    )
  }
  let client = host.getRestClient(app.appId)
  if (!client) {
    const cred = await host.credentialStore.getApp(app.appId)
    if (cred) {
      client = new LarkRestClient({
        appId: cred.appId,
        appSecret: cred.appSecret,
        region: cred.region
      })
    }
  }
  if (!client) {
    throw new Error(`Feishu / Lark app "${app.appId}" is not connected.`)
  }
  return { app, client }
}

/** Extracts `<appId>:<chatId|threadId>` when a Home Chat turn opener came from Feishu / Lark. */
export function extractLarkExternalIdFromOpener(body: AgentJournalItemBody): string | null {
  if (body.kind !== 'message') {
    return null
  }
  const direct =
    (body.connectorConversation?.source === 'lark'
      ? body.connectorConversation.externalId
      : null) ??
    (body.connectorDelivery?.conversation.source === 'lark'
      ? body.connectorDelivery.conversation.externalId
      : null) ??
    body.connectorClaim?.origin.find((entry) => entry.conversation.source === 'lark')?.conversation
      .externalId
  if (direct) {
    return direct
  }
  const parsed =
    body.asker?.source === 'lark' && body.asker.messageRef
      ? parseLarkMessageRef(body.asker.messageRef)
      : null
  return parsed ? `${parsed.appId}:${parsed.chatId}` : null
}

/** Maps a Lark thread or chat container id to its outbound delivery destination. */
export function buildLarkContainerDestination(
  stateStore: LarkStateStore,
  appId: string,
  containerId: string
): ResolvedLarkDestination {
  const thread = stateStore.findThread(appId, { threadId: containerId })
  if (thread) {
    const replyTarget = thread.replyMessageId ?? thread.rootMessageId
    return {
      kind: 'thread',
      receiveIdType: 'reply',
      receiveId: replyTarget,
      chatId: thread.chatId,
      threadId: thread.threadId,
      replyToMessageId: replyTarget,
      label: `Feishu / Lark thread ${thread.threadId}`
    }
  }
  return {
    kind: 'chat',
    receiveIdType: 'chat_id',
    receiveId: containerId,
    chatId: containerId,
    label: `Feishu / Lark chat ${containerId}`
  }
}
