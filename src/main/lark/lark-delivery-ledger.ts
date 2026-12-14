// Bounded per-replyId partial delivery ledger bound to (destination + contentHash) and idempotent text sender.
import { createHash } from 'node:crypto'
import { prepareAnswerDelivery } from './lark-cards'
import {
  postLarkOutboundMessage,
  type LarkLowLevelDestination,
  type LarkOutboundUploadedFile,
  type LarkUploadedMediaRef,
  type PreparedOutboundFile
} from './lark-outbound-files'
import type { LarkRestClient } from './lark-rest-client'

const MAX_PARTIAL_DELIVERY_ENTRIES = 500
const PARTIAL_DELIVERY_TTL_MS = 30 * 60 * 1_000

export type PartialLarkDeliveryState = {
  at: number
  destKey: string
  contentHash: string
  textMessageId?: string
  replyMdFileKey?: string
  replyMdMessageId?: string
  truncatedToReplyMd?: boolean
  uploadedAttachments: Map<number, LarkUploadedMediaRef>
  attachments: Map<number, LarkOutboundUploadedFile>
}

const partialDeliveries = new Map<string, PartialLarkDeliveryState>()

export function hashLarkDeliveryPayload(input: {
  mode: 'card' | 'plain'
  title?: string
  trimmedText: string
  files: readonly PreparedOutboundFile[]
}): string {
  const hash = createHash('sha256')
  hash.update(input.mode)
  hash.update('\0')
  hash.update(input.title ?? '')
  hash.update('\0')
  hash.update(input.trimmedText)
  hash.update('\0')
  hash.update(String(input.files.length))
  for (const file of input.files) {
    hash.update('\0')
    hash.update(file.fileName)
    hash.update('\0')
    hash.update(String(file.bytes.byteLength))
    hash.update('\0')
    hash.update(createHash('sha256').update(file.bytes).digest('hex'))
  }
  return hash.digest('hex')
}

export function getOrCreateLarkPartialDelivery(
  key: string,
  binding: { destKey: string; contentHash: string },
  now: number = Date.now()
): PartialLarkDeliveryState {
  const cutoff = now - PARTIAL_DELIVERY_TTL_MS
  for (const [k, entry] of partialDeliveries) {
    if (entry.at < cutoff) {
      partialDeliveries.delete(k)
    }
  }
  const existing = partialDeliveries.get(key)
  if (existing) {
    if (existing.destKey !== binding.destKey || existing.contentHash !== binding.contentHash) {
      throw new Error(
        'Retry ID was already used for a different Feishu / Lark destination or payload.'
      )
    }
    existing.at = now
    return existing
  }
  while (partialDeliveries.size >= MAX_PARTIAL_DELIVERY_ENTRIES) {
    const oldest = partialDeliveries.keys().next().value
    if (oldest === undefined) {
      break
    }
    partialDeliveries.delete(oldest)
  }
  const created: PartialLarkDeliveryState = {
    at: now,
    destKey: binding.destKey,
    contentHash: binding.contentHash,
    uploadedAttachments: new Map(),
    attachments: new Map()
  }
  partialDeliveries.set(key, created)
  return created
}

export function clearLarkPartialDeliveriesForTests(): void {
  partialDeliveries.clear()
}

export async function deliverLarkTextPart(input: {
  client: Pick<LarkRestClient, 'sendMessage' | 'replyMessage' | 'uploadFile'>
  dest: LarkLowLevelDestination
  botName: string
  trimmedText: string
  mode?: 'card' | 'plain'
  title?: string
  replyId?: string
  ledger?: PartialLarkDeliveryState
}): Promise<{ messageIds: string[]; truncatedToReplyMd: boolean }> {
  const { client, dest, trimmedText, ledger, replyId } = input
  const messageIds: string[] = []
  let truncatedToReplyMd = Boolean(ledger?.truncatedToReplyMd)
  if (!trimmedText) {
    return { messageIds, truncatedToReplyMd }
  }
  if (input.mode === 'plain') {
    const id =
      ledger?.textMessageId ??
      (await postLarkOutboundMessage(
        client,
        dest,
        'text',
        { text: input.title ? `${input.title}\n\n${trimmedText}` : trimmedText },
        replyId ? `${replyId}:text` : undefined
      ))
    if (id) {
      if (ledger) {
        ledger.textMessageId = id
      }
      messageIds.push(id)
    }
    return { messageIds, truncatedToReplyMd }
  }

  const markdown = input.title ? `**${input.title}**\n\n${trimmedText}` : trimmedText
  const prepared = prepareAnswerDelivery({ markdown, footerText: input.botName })
  const cardPayload = prepared.mode === 'card' ? prepared.card : prepared.summaryCard
  let replyMdFileKey = ledger?.replyMdFileKey
  if (prepared.mode === 'file_upload') {
    truncatedToReplyMd = true
    if (ledger) {
      ledger.truncatedToReplyMd = true
    }
    // Pre-upload reply.md before posting the summary card so upload failures leave no orphan card.
    if (!ledger?.replyMdMessageId && !replyMdFileKey) {
      const uploaded = await client.uploadFile({
        fileName: prepared.fileName,
        fileType: 'stream',
        bytes: prepared.fileBytes
      })
      if (!uploaded.fileKey) {
        throw new Error('Feishu / Lark file upload returned no file_key for reply.md.')
      }
      replyMdFileKey = uploaded.fileKey
      if (ledger) {
        ledger.replyMdFileKey = replyMdFileKey
      }
    }
  }
  const cardId =
    ledger?.textMessageId ??
    (await postLarkOutboundMessage(
      client,
      dest,
      'interactive',
      cardPayload,
      replyId ? `${replyId}:card` : undefined
    ))
  if (cardId) {
    if (ledger) {
      ledger.textMessageId = cardId
    }
    messageIds.push(cardId)
  }
  if (prepared.mode === 'file_upload') {
    let fileMsgId = ledger?.replyMdMessageId
    if (!fileMsgId) {
      fileMsgId = await postLarkOutboundMessage(
        client,
        dest,
        'file',
        { file_key: replyMdFileKey! },
        replyId ? `${replyId}:reply-md` : undefined
      )
      if (ledger && fileMsgId) {
        ledger.replyMdMessageId = fileMsgId
      }
    }
    if (fileMsgId) {
      messageIds.push(fileMsgId)
    }
  }
  return { messageIds, truncatedToReplyMd }
}
