// Local Feishu/Lark service row and workspace refs for `orca bot connectors`.
import type { BotConnectorService, BotConnectorWorkspace } from './bot-connectors-view'

export type LocalLarkAppView = {
  appId: string
  region: 'feishu' | 'lark'
  wsState: 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'failed'
  ownerOpenId?: string
  chats?: readonly { chatId: string; name: string }[]
  threads?: readonly { threadId: string; label?: string }[]
}

export type LocalLarkSignIn = {
  apps: readonly LocalLarkAppView[]
}

export function larkConnectorService(lark: LocalLarkSignIn): BotConnectorService {
  const signedIn = lark.apps.some((app) => app.wsState === 'connected')
  const detail = lark.apps
    .map(
      (app) =>
        `${app.appId} (${app.region}, ws: ${app.wsState}, ${app.ownerOpenId ? `owner: ${app.ownerOpenId}` : 'owner: unpaired'})`
    )
    .join('; ')
  return {
    source: 'lark',
    tool: 'orca lark',
    actsAs: 'bot',
    signedIn,
    ...(signedIn
      ? {}
      : {
          gap:
            lark.apps.length === 0
              ? 'Connect Feishu / Lark from Add connector on this bot.'
              : 'Feishu / Lark WebSocket connection is not live yet.'
        }),
    wakes: lark.apps.length > 0,
    ...(detail ? { detail } : {})
  }
}

export function larkConnectorWorkspaces(lark: LocalLarkSignIn): BotConnectorWorkspace[] {
  return lark.apps.map((app) => ({
    ref: `lark:${app.appId}`,
    source: 'lark',
    label: `${app.appId} (${app.region}${app.ownerOpenId ? `, owner ${app.ownerOpenId}` : ''})`,
    places: [
      ...(app.ownerOpenId
        ? [{ ref: `lark:${app.appId}:owner`, label: `Owner (${app.ownerOpenId})` }]
        : []),
      ...(app.chats ?? []).map((chat) => ({
        ref: `lark:${app.appId}:${chat.chatId}`,
        label: chat.name
      })),
      ...(app.threads ?? []).map((thread) => ({
        ref: `lark:${app.appId}:${thread.threadId}`,
        label: thread.label ?? `Thread ${thread.threadId}`
      }))
    ]
  }))
}
