// Dependencies the Feishu/Lark host service takes from its installer.
import type { Bot } from '../../shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  normalizeLarkAutoReplyChatIds,
  type LarkAppCredential,
  type LarkCredentialStore
} from './lark-credential-store'
import type { LarkApiErrorRecord, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage, LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'
import type { LarkWsConnectionState, LarkWsHistoryEntry, LarkWsManager } from './lark-ws-manager'

export type LarkAppRuntimeState = Omit<
  LarkAppCredential,
  'appSecret' | 'updatedAt' | 'autoReplyChatIds'
> & {
  autoReplyChatIds: string[]
  wsState: LarkWsConnectionState
  wsHistory: LarkWsHistoryEntry[]
  apiErrors: LarkApiErrorRecord[]
  pairingCode?: string
  lastInboundMessageAt?: number
}

export type LarkHostServiceDeps = {
  userDataPath: string
  getBots: () => readonly Bot[]
  seam: () => ExternalConversationSeam | null
  host: () => ExternalConversationHost
  replyJournal?: () => ConnectorReplyJournal | null
  credentialStore?: LarkCredentialStore
  stateStore?: LarkStateStore
  isEnabled?: () => boolean
  domainOverride?: string
  now?: () => number
  connectRetryBaseMs?: number
  syncRetryDelaysMs?: readonly number[]
  outboxRetryBaseMs?: number
  onOwnerPaired?: (botId: string, appId: string, ownerOpenId: string) => Promise<void>
}

export function mergeFreshLarkCredential(
  credential: LarkAppCredential,
  latestStored: LarkAppCredential | null,
  cachedNow: LarkAppCredential | undefined,
  revChanged: boolean
): LarkAppCredential {
  const autoReplyChatIds =
    revChanged && cachedNow?.autoReplyChatIds !== undefined
      ? cachedNow.autoReplyChatIds
      : (latestStored?.autoReplyChatIds ?? credential.autoReplyChatIds)
  const ownerOpenId = latestStored?.ownerOpenId ?? credential.ownerOpenId
  return {
    ...credential,
    ...(ownerOpenId ? { ownerOpenId } : {}),
    ...(autoReplyChatIds !== undefined ? { autoReplyChatIds } : {})
  }
}

export function buildLarkAppRuntimeState(
  entry: LarkAppCredential,
  ctx: {
    stateStore: LarkStateStore
    wsManager: LarkWsManager
    router: LarkRouter
    client: LarkRestClient | undefined
  }
): LarkAppRuntimeState {
  const { appSecret: _s, updatedAt: _u, autoReplyChatIds, ...meta } = entry
  const last = ctx.stateStore.getLastInboundMessageAt(meta.appId)
  return {
    ...meta,
    autoReplyChatIds: normalizeLarkAutoReplyChatIds(autoReplyChatIds),
    wsState: ctx.wsManager.getConnectionState(meta.appId),
    wsHistory: ctx.wsManager.getConnectionHistory(meta.appId),
    apiErrors: ctx.client?.lastErrors() ?? [],
    ...(!meta.ownerOpenId ? { pairingCode: ctx.router.ensurePairingCode(meta.appId) } : {}),
    ...(last !== undefined ? { lastInboundMessageAt: last } : {})
  }
}

export function isLarkRoutedStillAuthorized(
  routed: LarkRoutedMessage,
  appsCache: Map<string, LarkAppCredential>,
  getBots: () => readonly Bot[],
  router: LarkRouter
): boolean {
  const app = appsCache.get(routed.app.appId)
  const bot = app ? getBots().find((b) => b.id === app.botId) : null
  return Boolean(
    app &&
    bot &&
    !bot.paused &&
    app.botId === routed.bot.id &&
    router.isSenderAuthorized(app, bot, routed.event.senderOpenId)
  )
}

export async function completeLarkOwnerPairing(
  app: LarkAppCredential,
  ownerOpenId: string,
  chatId: string,
  ctx: {
    credentialStore: LarkCredentialStore
    appsCache: Map<string, LarkAppCredential>
    client: LarkRestClient | undefined
    onOwnerPaired?: (botId: string, appId: string, ownerOpenId: string) => Promise<void>
  }
): Promise<void> {
  const updated = await ctx.credentialStore.updateApp(app.appId, { ownerOpenId })
  if (updated) {
    ctx.appsCache.set(app.appId, updated)
  }
  await ctx.onOwnerPaired?.(app.botId, app.appId, ownerOpenId)
  await ctx.client
    ?.sendMessage({
      receiveIdType: 'chat_id',
      receiveId: chatId,
      msgType: 'text',
      content: JSON.stringify({ text: 'Owner linked. You can message me here anytime.' })
    })
    .catch(() => undefined)
}
