// Outbound Card JSON 2.0 and file delivery helpers for LarkBridge.
import type {
  ConnectorAsker,
  ConnectorContextItem
} from '../../shared/connectors/connector-cloud-contract'
import { prepareAnswerDelivery } from './lark-cards'
import { LarkApiError } from './lark-http-transport'
import { larkMessageRef } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router'

export const DISPATCH_FAILED_TEXT =
  'Something went wrong and I could not start on this. Please send it again.'

export class LarkLifecycleAbortedError extends Error {
  constructor() {
    super('lark_lifecycle_aborted')
    this.name = 'LarkLifecycleAbortedError'
  }
}

export type LarkDeliveryTarget = {
  appId: string
  botName: string
  chatId: string
  replyToMessageId?: string
  isGroup: boolean
}

export type ActiveLarkTurnUi = LarkDeliveryTarget & {
  /** Monotonic lifecycle generation for `appId`; direct replies abort if the app was unbound/rebound. */
  appGeneration?: number
  /** Delivery ids (inbound Lark message ids) of the messages this turn answers. */
  deliveryIds: string[]
  statusMessageId?: string
  /** Set synchronously once the turn reaches terminal state or hands off its card to the drainer. */
  finalized?: boolean
  /** Set when drainer already answered/consumed this turn (e.g. while deferred card creation was in flight). */
  consumedByDrainer?: boolean
  /** In-flight deferred Thinking card creation promise, if any. */
  pendingCardPromise?: Promise<string | undefined>
  /** Serialized in-flight non-final status card PATCH; final PATCH awaits this first. */
  inFlightPatch?: Promise<void>
  lastPatchedAt: number
  startedAt: number
}

export function buildConnectorAsker(
  routed: LarkRoutedMessage,
  text: string = routed.text,
  extraContext: readonly ConnectorContextItem[] = []
): ConnectorAsker {
  return {
    userId: routed.event.senderOpenId,
    ...(routed.senderName ? { name: routed.senderName } : {}),
    role: routed.role,
    text,
    messageRef: larkMessageRef(routed.app.appId, routed.event.chatId, routed.event.messageId),
    place: { kind: routed.isGroup ? 'channel' : 'direct_message', id: routed.event.chatId },
    context: [
      ...extraContext,
      ...routed.teammateContext.map((line) => ({
        kind: 'no_access' as const,
        userId: line.userId,
        ...(line.name ? { name: line.name } : {}),
        text: line.text
      }))
    ]
  }
}

const chatKey = (appId: string, chatId: string): string => `${appId}:${chatId}`

const MESSAGE_UNAVAILABLE_CODES = new Set([230011, 230050])

export const isTargetMessageUnavailableError = (error: unknown): boolean =>
  error instanceof LarkApiError &&
  error.httpStatus === 400 &&
  error.code !== null &&
  MESSAGE_UNAVAILABLE_CODES.has(error.code)

export const isPermanentLarkClientError = (error: unknown): boolean =>
  error instanceof LarkApiError &&
  error.httpStatus >= 400 &&
  error.httpStatus < 500 &&
  error.httpStatus !== 429 &&
  error.httpStatus !== 401

const isReplyInThreadRejection = (error: unknown): boolean =>
  isPermanentLarkClientError(error) && !isTargetMessageUnavailableError(error)

/** Prefers reply_in_thread; turns threads off for the chat only once a plain reply to the same root succeeds. */
export async function replyPreferringThread<T>(
  reply: (inThread: boolean) => Promise<T>,
  replyInThreadDisabled: Set<string> | undefined,
  appId: string,
  chatId: string,
  isStillActive?: () => boolean
): Promise<T> {
  const key = chatKey(appId, chatId)
  if (replyInThreadDisabled?.has(key)) {
    return reply(false)
  }
  try {
    return await reply(true)
  } catch (error) {
    if (!isReplyInThreadRejection(error)) {
      throw error
    }
    if (isStillActive && !isStillActive()) {
      throw new LarkLifecycleAbortedError()
    }
    // The 4xx may come from the root message itself (recalled, deleted), which fails a plain reply too.
    const plain = await reply(false)
    replyInThreadDisabled?.add(key)
    console.warn('[lark-bridge] reply_in_thread rejected; falling back to plain reply', {
      appId,
      chatId,
      code: error instanceof LarkApiError ? error.code : null
    })
    return plain
  }
}

/** Delivers a card/file, falling back from reply_in_thread when rejected, and throwing on transient errors. */
export async function deliverLarkMessage(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  msgType: 'interactive' | 'file',
  content: Record<string, unknown>,
  options: {
    replyInThreadDisabled?: Set<string>
    uuid?: string
    isStillActive?: () => boolean
  } = {}
): Promise<{ messageId: string }> {
  const replyToMessageId = target.replyToMessageId
  if (!target.isGroup || !replyToMessageId) {
    return client.sendMessage({
      receiveIdType: 'chat_id',
      receiveId: target.chatId,
      msgType,
      content,
      uuid: options.uuid
    })
  }
  return replyPreferringThread(
    (replyInThread) =>
      client.replyMessage({
        messageId: replyToMessageId,
        msgType,
        content,
        replyInThread,
        uuid: options.uuid
      }),
    options.replyInThreadDisabled,
    target.appId,
    target.chatId,
    options.isStillActive
  )
}

export type DeliverLarkAnswerOptions = {
  replyInThreadDisabled: Set<string>
  uuid?: string
  statusMessageId?: string
  inFlightPatch?: Promise<void>
  summaryCardDelivered?: boolean
  onSummaryCardDelivered?: () => void
  onPermanentPatchFailure?: (error: unknown) => void
  isStillActive?: () => boolean
}

const stillActive = (options: Pick<DeliverLarkAnswerOptions, 'isStillActive'>): boolean =>
  !options.isStillActive || options.isStillActive()

async function deliverOrPatchCard(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  card: Record<string, unknown>,
  options: DeliverLarkAnswerOptions
): Promise<boolean> {
  if (!stillActive(options)) {
    return false
  }
  if (options.statusMessageId) {
    if (options.inFlightPatch) {
      await options.inFlightPatch.catch(() => undefined)
      if (!stillActive(options)) {
        return false
      }
    }
    try {
      await client.patchCardMessage(options.statusMessageId, card)
      return true
    } catch (patchError) {
      if (!stillActive(options)) {
        return false
      }
      if (!isPermanentLarkClientError(patchError)) {
        throw patchError
      }
      console.warn('[lark-bridge] status card permanently unpatchable; falling back to new card', {
        appId: target.appId,
        statusMessageId: options.statusMessageId,
        error: patchError
      })
      options.onPermanentPatchFailure?.(patchError)
    }
  }
  if (!stillActive(options)) {
    return false
  }
  try {
    await deliverLarkMessage(client, target, 'interactive', card, {
      replyInThreadDisabled: options.replyInThreadDisabled,
      uuid: options.uuid,
      isStillActive: options.isStillActive
    })
    return true
  } catch (error) {
    if (error instanceof LarkLifecycleAbortedError) {
      return false
    }
    throw error
  }
}

/**
 * Delivers a final answer card (or >24KB summary + reply.md), patching `statusMessageId` in place
 * when available and falling back to POST only on permanent non-updatable card errors.
 * Returns `false` when aborted because `isStillActive()` became false before completion.
 */
export async function deliverLarkAnswer(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  markdown: string,
  footerText: string,
  options: DeliverLarkAnswerOptions
): Promise<boolean> {
  if (!stillActive(options)) {
    return false
  }
  const delivery = prepareAnswerDelivery({ markdown, footerText })
  if (delivery.mode === 'card') {
    return deliverOrPatchCard(client, target, delivery.card, options)
  }
  const uploaded = await client.uploadFile({
    fileName: delivery.fileName,
    fileType: 'stream',
    bytes: delivery.fileBytes
  })
  if (!uploaded.fileKey) {
    throw new Error('Lark file upload returned no file key')
  }
  if (!stillActive(options)) {
    return false
  }
  if (!options.summaryCardDelivered) {
    const delivered = await deliverOrPatchCard(client, target, delivery.summaryCard, {
      ...options,
      uuid: options.uuid ? `${options.uuid}:card` : undefined
    })
    if (!delivered || !stillActive(options)) {
      return false
    }
    options.onSummaryCardDelivered?.()
  }
  if (!stillActive(options)) {
    return false
  }
  try {
    await deliverLarkMessage(
      client,
      target,
      'file',
      { file_key: uploaded.fileKey },
      {
        replyInThreadDisabled: options.replyInThreadDisabled,
        uuid: options.uuid ? `${options.uuid}:file` : undefined,
        isStillActive: options.isStillActive
      }
    )
    return true
  } catch (error) {
    if (error instanceof LarkLifecycleAbortedError) {
      return false
    }
    throw error
  }
}

export function notifyLarkDispatchFailed(
  client: LarkRestClient | null | undefined,
  messageId: string
): Promise<void> {
  return replyLarkText(client, messageId, DISPATCH_FAILED_TEXT)
}

/** Best effort: a notice that cannot be posted is dropped. */
export async function replyLarkText(
  client: LarkRestClient | null | undefined,
  messageId: string,
  text: string
): Promise<void> {
  await client
    ?.replyMessage({
      messageId,
      msgType: 'text',
      content: JSON.stringify({ text }),
      replyInThread: false
    })
    .catch(() => undefined)
}
