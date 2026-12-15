// Host lifecycle coordinator for Feishu/Lark: runs on Desktop and paired orca serve / orcad.
import { join } from 'node:path'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { recheckLarkApproval } from './lark-approval-recheck'
import { LarkBridge } from './lark-bridge'
import { replyLarkText } from './lark-bridge-delivery'
import {
  defaultLarkCredentialStorePath,
  LarkCredentialStore,
  type LarkAppCredential
} from './lark-credential-store'
import { LarkHostRetryScheduler } from './lark-host-retry'
import {
  buildLarkAppRuntimeState,
  completeLarkOwnerPairing,
  forgetLarkBotApps,
  isLarkRoutedStillAuthorized,
  LarkAppVersionTracker,
  mergeFreshLarkCredential,
  syncLarkSavedApps,
  type LarkAppRuntimeState,
  type LarkHostServiceDeps
} from './lark-host-service-types'
import { clearAllStagedLarkOutboundUploads } from './lark-outbound-upload-store'
import { LarkRestClient } from './lark-rest-client'
import { LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'
import { larkConnectorOn, onLarkConnectorSwitched } from './lark-switch'
import { LarkWsManager } from './lark-ws-manager'

export type { LarkAppRuntimeState, LarkHostServiceDeps } from './lark-host-service-types'

export class LarkHostService {
  readonly credentialStore: LarkCredentialStore
  readonly stateStore: LarkStateStore
  readonly wsManager: LarkWsManager
  readonly router: LarkRouter
  readonly bridge: LarkBridge
  private readonly deps: LarkHostServiceDeps
  private readonly isEnabled: () => boolean
  private readonly appsCache = new Map<string, LarkAppCredential>()
  private readonly versions = new LarkAppVersionTracker()
  private readonly clients = new Map<string, LarkRestClient>()
  private readonly retries: LarkHostRetryScheduler
  private unwatchSwitch: (() => void) | null = null
  private stateLoaded = false
  private started = false
  private closed = false

  constructor(deps: LarkHostServiceDeps) {
    this.deps = deps
    this.isEnabled = deps.isEnabled ?? larkConnectorOn
    this.retries = new LarkHostRetryScheduler({
      connectRetryBaseMs: deps.connectRetryBaseMs,
      syncRetryDelaysMs: deps.syncRetryDelaysMs,
      canRun: () => !this.closed && this.started && this.isEnabled()
    })
    this.credentialStore =
      deps.credentialStore ??
      new LarkCredentialStore(defaultLarkCredentialStorePath(deps.userDataPath))
    this.stateStore =
      deps.stateStore ?? new LarkStateStore(join(deps.userDataPath, 'lark-state.json'))
    this.bridge = new LarkBridge({
      seam: deps.seam,
      host: deps.host,
      stateStore: this.stateStore,
      getClient: (appId) => this.clients.get(appId) ?? null,
      listConnectedAppIds: () => [...this.clients.keys()],
      getBotNameForApp: (appId) => {
        const app = this.appsCache.get(appId)
        return this.deps.getBots().find((b) => b.id === app?.botId)?.name ?? app?.botName ?? 'Orca'
      },
      getRouter: () => this.router,
      isAuthorizedStillValid: (routed) =>
        isLarkRoutedStillAuthorized(routed, this.appsCache, this.deps.getBots, this.router),
      replyJournal:
        deps.replyJournal ??
        (() => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null),
      now: deps.now,
      outboxRetryBaseMs: deps.outboxRetryBaseMs
    })
    this.router = new LarkRouter({
      stateStore: this.stateStore,
      getApp: (appId) => this.appsCache.get(appId) ?? null,
      getBot: (botId) => this.deps.getBots().find((b) => b.id === botId) ?? null,
      onAuthorizedMessage: (routed) => {
        void recheckLarkApproval(this, routed.app)
        return this.bridge.dispatchInbound(routed)
      },
      sendNotice: (app, event, text) =>
        replyLarkText(this.clients.get(app.appId), event.messageId, text),
      onOwnerPaired: (app, ownerOpenId, chatId) =>
        completeLarkOwnerPairing(app, ownerOpenId, chatId, {
          credentialStore: this.credentialStore,
          appsCache: this.appsCache,
          client: this.clients.get(app.appId),
          onOwnerPaired: this.deps.onOwnerPaired
        }),
      onPromptAnswer: (prompt, optionId, actorOpenId) =>
        this.bridge.answerPrompt(prompt, optionId, actorOpenId),
      onStopRequested: (appId, externalId) => this.bridge.cancelConversation(appId, externalId),
      now: deps.now
    })
    this.wsManager = new LarkWsManager({
      stateStore: this.stateStore,
      isEnabled: this.isEnabled,
      now: deps.now,
      handlers: {
        onStateChange: (appId, state) => {
          if (state === 'connected') {
            void this.bridge.drainReplies(appId)
          }
        },
        onMessage: (event) => this.router.handleMessage(event),
        onCardAction: (event) => this.router.handleCardAction(event)
      }
    })
  }

  async start(): Promise<void> {
    if (this.started) {
      return
    }
    this.started = true
    this.unwatchSwitch = onLarkConnectorSwitched((on) => {
      if (on) {
        this.retries.resetSync()
        void this.syncSavedApps().catch((e: unknown) => {
          console.warn('[lark] start failed', e)
          this.retries.scheduleSync(() => this.syncSavedApps())
        })
      } else {
        this.pauseAll()
      }
    })
    if (this.isEnabled()) {
      await this.syncSavedApps()
    }
  }

  stop(): void {
    this.unwatchSwitch?.()
    this.unwatchSwitch = null
    this.started = false
    this.pauseAll()
    if (!this.closed) {
      this.closed = true
      this.stateStore.close()
    }
  }

  /** Wakes the outbox drainer after the shared journal fills Lark reply rows. */
  repliesFilled(): void {
    if (this.isEnabled()) {
      void this.bridge.drainReplies()
    }
  }

  async syncSavedApps(): Promise<void> {
    if (this.closed || !this.isEnabled()) {
      return
    }
    this.retries.clearSync()
    if (!this.stateLoaded) {
      this.stateLoaded = true
      await this.stateStore.load()
    }
    await syncLarkSavedApps({
      credentialStore: this.credentialStore,
      getBots: this.deps.getBots,
      retries: this.retries,
      connectAppWithRetry: (app) => this.connectAppWithRetry(app),
      resync: () => this.syncSavedApps()
    })
  }

  async connectAppWithRetry(credential: LarkAppCredential): Promise<boolean> {
    if (!this.isEnabled()) {
      return false
    }
    const gen = this.versions.lifecycleOf(credential.appId)
    try {
      return await this.connectApp(credential)
    } catch (error: unknown) {
      if (this.versions.lifecycleOf(credential.appId) !== gen) {
        return false
      }
      console.warn('[lark] failed to connect app; scheduling retry', {
        appId: credential.appId,
        error
      })
      this.retries.scheduleConnect(
        credential,
        () =>
          this.appsCache.has(credential.appId) &&
          this.versions.lifecycleOf(credential.appId) === gen,
        () => this.connectAppWithRetry(credential)
      )
      return false
    }
  }

  async connectApp(credential: LarkAppCredential): Promise<boolean> {
    if (this.closed || !this.isEnabled()) {
      return false
    }
    const { appId, appSecret, region } = credential
    const gen = this.versions.lifecycleOf(appId)
    const revBefore = this.versions.configOf(appId)
    const latest = await this.credentialStore.getApp(appId)
    const stale = () => this.closed || !this.isEnabled() || this.versions.lifecycleOf(appId) !== gen
    if (!latest || stale()) {
      return false
    }
    const revChanged = this.versions.configOf(appId) !== revBefore
    const effective = mergeFreshLarkCredential(
      credential,
      latest,
      this.appsCache.get(appId),
      revChanged
    )
    this.retries.clearConnect(appId)
    this.bridge.clearApp(appId)
    this.appsCache.set(appId, effective)
    if (!effective.ownerOpenId) {
      this.router.ensurePairingCode(appId)
    }
    const baseUrl = this.deps.domainOverride
    this.clients.set(
      appId,
      new LarkRestClient({ appId, appSecret, region, ...(baseUrl ? { baseUrl } : {}) })
    )
    this.bridge.startWatching()
    const started = await this.wsManager.connectApp({
      appId,
      appSecret,
      region,
      domainOverride: baseUrl
    })
    if (stale()) {
      this.wsManager.disconnectApp(appId)
      return false
    }
    this.retries.resetConnect(appId)
    void this.bridge.drainReplies(appId)
    return started
  }

  async disconnectApp(appId: string, options: { deleteCredentials?: boolean } = {}): Promise<void> {
    this.teardownAppMemory(appId)
    if (options.deleteCredentials) {
      await this.credentialStore.deleteApp(appId)
      this.stateStore.purgeApp(appId)
      this.teardownAppMemory(appId)
    }
  }

  forgetBot(botId: string): Promise<string[]> {
    return forgetLarkBotApps(botId, {
      appsCache: this.appsCache,
      credentialStore: this.credentialStore,
      stateStore: this.stateStore,
      teardownAppMemory: (appId) => this.teardownAppMemory(appId)
    })
  }

  getRestClient(appId: string): LarkRestClient | null {
    return this.clients.get(appId) ?? null
  }

  async setAutoReplyChatIds(appId: string, chatIds: readonly string[]) {
    const updated = await this.credentialStore.updateApp(appId, { autoReplyChatIds: [...chatIds] })
    if (updated) {
      this.versions.bumpConfig(appId)
      if (this.appsCache.has(appId)) {
        this.appsCache.set(appId, updated)
      }
    }
    return updated
  }

  async listAppStates(botId?: string): Promise<LarkAppRuntimeState[]> {
    const stored = botId
      ? await this.credentialStore.getAppsForBot(botId)
      : await this.credentialStore.listApps()
    const { stateStore, wsManager, router, clients } = this
    return stored.map((entry) =>
      buildLarkAppRuntimeState(entry, {
        stateStore,
        wsManager,
        router,
        client: clients.get(entry.appId)
      })
    )
  }

  private teardownAppMemory(appId: string): void {
    this.versions.bumpLifecycle(appId)
    this.retries.resetConnect(appId)
    this.wsManager.disconnectApp(appId)
    this.appsCache.delete(appId)
    this.clients.delete(appId)
    this.router.clearAppMemory(appId)
    this.bridge.clearApp(appId)
  }

  private pauseAll(): void {
    this.versions.bumpAllLifecycles([...this.appsCache.keys(), ...this.clients.keys()])
    this.retries.clearAll()
    this.wsManager.disconnectAll()
    this.bridge.stopWatching()
    this.appsCache.clear()
    this.clients.clear()
    clearAllStagedLarkOutboundUploads()
  }
}
