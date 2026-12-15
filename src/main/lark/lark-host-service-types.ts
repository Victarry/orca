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
import { hasMissingBoundLarkApps, type LarkHostRetryScheduler } from './lark-host-retry'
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

/** Tracks per-app lifecycle generations (monotonic across teardowns) and config write revisions. */
export class LarkAppVersionTracker {
  private readonly lifecycle = new Map<string, number>()
  private readonly config = new Map<string, number>()

  lifecycleOf(appId: string): number {
    return this.lifecycle.get(appId) ?? 0
  }

  configOf(appId: string): number {
    return this.config.get(appId) ?? 0
  }

  bumpLifecycle(appId: string): void {
    this.lifecycle.set(appId, this.lifecycleOf(appId) + 1)
    this.config.delete(appId)
  }

  bumpConfig(appId: string): void {
    this.config.set(appId, this.configOf(appId) + 1)
  }

  bumpAllLifecycles(extraAppIds: Iterable<string>): void {
    for (const appId of new Set([...this.lifecycle.keys(), ...extraAppIds])) {
      this.lifecycle.set(appId, this.lifecycleOf(appId) + 1)
    }
    this.config.clear()
  }
}

export async function forgetLarkBotApps(
  botId: string,
  ctx: {
    appsCache: Map<string, LarkAppCredential>
    credentialStore: LarkCredentialStore
    stateStore: LarkStateStore
    teardownAppMemory: (appId: string) => void
  }
): Promise<string[]> {
  const activeIds = [...ctx.appsCache.values()].flatMap((e) => (e.botId === botId ? [e.appId] : []))
  activeIds.forEach((appId) => ctx.teardownAppMemory(appId))
  let storedIds: string[] = []
  try {
    storedIds = await ctx.credentialStore.deleteAppsForBot(botId)
  } finally {
    for (const appId of new Set([...activeIds, ...storedIds])) {
      ctx.teardownAppMemory(appId)
      ctx.stateStore.purgeApp(appId)
    }
  }
  return [...new Set([...activeIds, ...storedIds])]
}

export async function syncLarkSavedApps(ctx: {
  credentialStore: LarkCredentialStore
  getBots: () => readonly Bot[]
  retries: LarkHostRetryScheduler
  connectAppWithRetry: (app: LarkAppCredential) => Promise<boolean>
  resync: () => Promise<void>
}): Promise<void> {
  const apps = await ctx.credentialStore.listApps()
  const bots = ctx.getBots()
  const validBotIds = new Set(bots.map((b) => b.id))
  const loadedAppIds = new Set<string>()
  for (const app of apps) {
    if (validBotIds.has(app.botId)) {
      loadedAppIds.add(app.appId)
      await ctx.connectAppWithRetry(app)
    }
  }
  if (hasMissingBoundLarkApps(bots, loadedAppIds)) {
    ctx.retries.scheduleSync(ctx.resync)
  } else {
    ctx.retries.resetSync()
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
