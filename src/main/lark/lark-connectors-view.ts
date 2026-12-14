// Local Feishu/Lark connector snapshot with 3-second bounded chat lookup for `orca bot connectors`.
import {
  larkConnectorWorkspaces,
  type BotConnectorWorkspace,
  type LocalLarkAppView,
  type LocalLarkSignIn
} from '../../shared/bots/bot-connectors-view'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { larkConnectorOn } from './lark-switch'

const DEFAULT_CHAT_LIST_TIMEOUT_MS = 3_000

async function listAppChatsBounded(
  listChats: () => Promise<{ items: { chatId: string; name: string }[] }>,
  timeoutMs: number
): Promise<{ chatId: string; name: string }[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      listChats().then((res) => res.items.map(({ chatId, name }) => ({ chatId, name }))),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs)
        timer.unref?.()
      })
    ])
    return result ?? []
  } catch {
    return []
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

export async function readLocalLarkConnectors(
  runtime: Pick<OrcaRuntimeService, 'larkHost' | 'ensureLarkHost'>,
  botId: string,
  options: { chatTimeoutMs?: number } = {}
): Promise<{ signIn: LocalLarkSignIn; workspaces: BotConnectorWorkspace[] } | null> {
  if (!larkConnectorOn()) {
    return null
  }
  const ensured = await runtime.ensureLarkHost?.().catch(() => null)
  const host = ensured ?? runtime.larkHost
  if (!larkConnectorOn() || !host) {
    return null
  }
  const apps = await host.listAppStates(botId)
  if (apps.length === 0) {
    return null
  }
  const timeoutMs = options.chatTimeoutMs ?? DEFAULT_CHAT_LIST_TIMEOUT_MS
  const views: LocalLarkAppView[] = await Promise.all(
    apps.map(async (app) => {
      const client = host.getRestClient(app.appId)
      const chats = client
        ? await listAppChatsBounded(() => client.listChats({ pageSize: 50 }), timeoutMs)
        : []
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
