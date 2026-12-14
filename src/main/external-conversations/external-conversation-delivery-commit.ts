import { botChatFor } from './external-conversation-bots'
import {
  type ChatDeliveries,
  linkedChat,
  type LinkableChat
} from './external-conversation-chat-delivery'
import { fetchAskerImages } from './connector-asker-images'
import type {
  ExternalConversationHost,
  ExternalConversationSeamDeps
} from './external-conversation-host'
import { recordLastTurn } from './external-conversation-last-turn'
import type { LinkedConversation } from './external-conversation-links'
import { resumeRefusal } from './external-conversation-resume'
import {
  conversationId,
  isDeliveryCancelled,
  refused,
  type ConnectorMessage,
  type ConversationKey,
  type Delivery
} from './external-conversation-types'

export type ConversationDeliveryCommitContext = {
  deps: ExternalConversationSeamDeps
  chatDeliveries: ChatDeliveries
  rememberLinked: (key: ConversationKey, worktreeId: string) => void
}

export async function commitDeliveryToChat(
  context: ConversationDeliveryCommitContext,
  host: ExternalConversationHost,
  key: ConversationKey,
  chat: LinkableChat,
  message: ConnectorMessage & { deliveryId: string },
  signal: AbortSignal
): Promise<Delivery> {
  if (isDeliveryCancelled(signal, message.beforeCommit)) {
    return refused('conversation_cancelled')
  }
  context.rememberLinked(key, chat.worktreeId)
  // A bot's request (and any carried follow-ups) may list images; they go with its words.
  const images = await fetchAskerImages(context.deps.askerImages, chat, key, message, signal)
  // Re-check app cancellation & authorization right before the final commit into the chat.
  if (isDeliveryCancelled(signal, message.beforeCommit)) {
    return refused('conversation_cancelled')
  }
  const delivered = await context.chatDeliveries.deliver(host.chat, key, chat, {
    ...message,
    signal,
    ...(images.length > 0 ? { images } : {})
  })
  // Its outbox row may have committed even when the send was then rejected: watch from now on.
  if (message.reply) {
    context.deps.replyAdmitted?.(chat.sessionId)
  }
  // A new conversation's link is written only once its chat took the message, after admission.
  if (delivered.outcome !== 'refused') {
    recordLastTurn(context.deps, key, 'conversation', {
      worktreeId: chat.worktreeId,
      sshHostId: null
    })
  }
  return delivered
}

export async function commitLinkedDelivery(
  context: ConversationDeliveryCommitContext,
  host: ExternalConversationHost,
  key: ConversationKey,
  { workspace, link }: LinkedConversation,
  message: ConnectorMessage & { deliveryId: string },
  signal: AbortSignal
): Promise<Delivery> {
  const chat = link.bot
    ? await botChatFor(context.deps.store, host.bots, key, link.bot, message)
    : linkedChat(workspace.worktreeId, link)
  if (isDeliveryCancelled(signal, message.beforeCommit)) {
    return refused('conversation_cancelled')
  }
  if ('outcome' in chat) {
    return chat
  }
  const refusal = await resumeRefusal(message, host.chat, chat.sessionId, { workspace, link })
  if (refusal) {
    return refusal
  }
  return commitDeliveryToChat(context, host, key, chat, message, signal)
}

export function rememberLinkedConversation(
  linked: Map<string, { key: ConversationKey; worktreeId: string }>,
  key: ConversationKey,
  worktreeId: string
): void {
  linked.set(conversationId(key), { key, worktreeId })
}
