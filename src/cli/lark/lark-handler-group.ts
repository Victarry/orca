import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const LARK_HANDLER_GROUP: HandlerGroup = {
  name: 'lark',
  keys: ['lark status', 'lark chats', 'lark read', 'lark send', 'lark react'],
  load: async () => (await import('./lark.js')).LARK_HANDLERS
}
