// Local Feishu/Lark connector snapshot with read-scope enforcement for `orca bot connectors`.
import type { Bot } from '../../shared/bot-types'
import {
  larkConnectorWorkspaces,
  type BotConnectorWorkspace,
  type LocalLarkAppView,
  type LocalLarkSignIn
} from '../../shared/bots/bot-connectors-view'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcContext } from '../runtime/rpc/core'
import { resolveLarkActorCaller } from './lark-cli-caller'
import {
  assertLarkSessionActionAllowed,
  larkReadScopeOfGuard,
  type LarkReadScope
} from './lark-proactive-guard'
import { larkConnectorOn } from './lark-switch'

const DEFAULT_CHAT_LIST_TIMEOUT_MS = 3_000

async function runBounded<T>(work: () => Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs)
        timer.unref?.()
      })
    ])
  } catch {
    return null
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

export async function readLocalLarkConnectors(
  runtime: Pick<OrcaRuntimeService, 'larkHost' | 'ensureLarkHost'>,
  botId: string,
  options: { chatTimeoutMs?: number; readScope?: LarkReadScope } = {}
): Promise<{ signIn: LocalLarkSignIn; workspaces: BotConnectorWorkspace[] } | null> {
  if (!larkConnectorOn()) {
    return null
  }
  const { readScope } = options
  if (readScope?.kind === 'none') {
    return null
  }
  const ensured = await runtime.ensureLarkHost?.().catch(() => null)
  const host = ensured ?? runtime.larkHost
  if (!larkConnectorOn() || !host) {
    return null
  }
  const allApps = await host.listAppStates(botId)
  const apps = readScope ? allApps.filter((app) => app.appId === readScope.appId) : allApps
  if (apps.length === 0) {
    return null
  }
  const timeoutMs = options.chatTimeoutMs ?? DEFAULT_CHAT_LIST_TIMEOUT_MS
  const views: LocalLarkAppView[] = await Promise.all(
    apps.map(async (app) => {
      const client = host.getRestClient(app.appId)
      if (readScope) {
        // Non-owner scoped turn: never enumerate listChats, other apps, or ownerOpenId.
        if (readScope.kind === 'thread') {
          return {
            appId: app.appId,
            region: app.region,
            wsState: app.wsState,
            threads: [{ threadId: readScope.threadId }]
          }
        }
        const info = client?.getChatInfo
          ? await runBounded(() => client.getChatInfo(readScope.chatId), timeoutMs)
          : null
        return {
          appId: app.appId,
          region: app.region,
          wsState: app.wsState,
          chats: [{ chatId: readScope.chatId, name: info?.name || readScope.chatId }]
        }
      }
      const listed = client
        ? await runBounded(
            () =>
              client
                .listChats({ pageSize: 50 })
                .then((res) => res.items.map(({ chatId, name }) => ({ chatId, name }))),
            timeoutMs
          )
        : null
      const chats = listed ?? []
      return {
        appId: app.appId,
        region: app.region,
        wsState: app.wsState,
        ...(app.ownerOpenId ? { ownerOpenId: app.ownerOpenId } : {}),
        ...(chats.length > 0 ? { chats } : {})
      }
    })
  )
  const signIn: LocalLarkSignIn = { apps: views }
  return { signIn, workspaces: larkConnectorWorkspaces(signIn) }
}

/** Enforces the same verified caller & read-scope guard as `cliChats` for `bots.connectors`. */
export async function readScopedLocalLarkConnectors(
  context: RpcContext,
  bot: Pick<Bot, 'id' | 'name'>,
  callerSessionId: string,
  options: { chatTimeoutMs?: number } = {}
): Promise<{ signIn: LocalLarkSignIn; workspaces: BotConnectorWorkspace[] } | null> {
  if (!larkConnectorOn()) {
    return null
  }
  const ensured = await context.runtime.ensureLarkHost?.().catch(() => null)
  const host = ensured ?? context.runtime.larkHost
  if (!larkConnectorOn() || !host) {
    return null
  }
  let actor
  try {
    actor = resolveLarkActorCaller(context, { callerSessionId, bot: bot.id })
  } catch {
    return null
  }
  const readScope =
    actor.kind === 'bot-session'
      ? larkReadScopeOfGuard(
          await assertLarkSessionActionAllowed({
            runtime: context.runtime,
            callerSessionId: actor.botSessionId,
            verb: 'read',
            workerDispatch: actor.workerDispatch,
            stateStore: host.stateStore
          })
        )
      : undefined
  return readLocalLarkConnectors(context.runtime, bot.id, { ...options, readScope })
}
