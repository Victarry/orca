// Downloads, sniffs, and stores inbound Feishu/Lark attachments with bounded concurrency, caps, and degradation.
import { detectImageFileSignature } from '../../shared/file-content/image-file-signature'
import {
  MAX_ASKER_IMAGE_BYTES,
  MAX_ASKER_IMAGES
} from '../external-conversations/connector-asker-images'
import { PI_UNSHRUNK_IMAGE_LIMITS } from '../pi/rpc/prompts/rpc-prompt'
import {
  fallbackLarkAttachmentDisplayName,
  formatLarkAttachmentReference,
  resolveLarkAttachmentFileName,
  sanitizeLarkAttachmentName
} from './lark-attachment-sniff'
import { replyLarkText } from './lark-bridge-delivery'
import { LarkAttachmentTooLargeError } from './lark-http-transport'
import {
  createStoreResolver,
  describeDownloadFailure,
  finalizeLarkInboundOutcomes,
  formatLimitLabel,
  type DownloadOutcome,
  type LarkAttachmentStoreFn,
  type LarkPreparedInboundMessage,
  type StoredCover
} from './lark-inbound-attachment-format'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'

export {
  formatLarkAttachmentReference,
  sanitizeLarkAttachmentName,
  type LarkAttachmentStoreFn,
  type LarkPreparedInboundMessage
}

export const LARK_MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
/** Pi-compatible single inline image cap (3.75 MiB) aligned with connector-asker-images. */
export const LARK_MAX_INLINE_IMAGE_BYTES = Math.min(
  MAX_ASKER_IMAGE_BYTES,
  PI_UNSHRUNK_IMAGE_LIMITS.image
)
/** Pi-compatible cumulative inline image budget per message (6 MiB); excess images degrade to @<storePath>. */
export const LARK_MAX_INLINE_IMAGE_TOTAL_BYTES = PI_UNSHRUNK_IMAGE_LIMITS.total
export const LARK_MAX_INBOUND_ATTACHMENTS = 6
export const LARK_MAX_INLINE_IMAGES = MAX_ASKER_IMAGES
export const LARK_ATTACHMENTS_BUDGET_MS = 25_000
export const LARK_ATTACHMENTS_CONCURRENCY = 2

export type LarkInboundAttachmentsOptions = {
  storeFile?: LarkAttachmentStoreFn
  ensureHostChat?: () => Promise<unknown> | undefined
  now?: () => number
  maxBytes?: number
  maxInlineImageBytes?: number
  maxInlineImageTotalBytes?: number
  maxAttachments?: number
  maxInlineImages?: number
  budgetMs?: number
  concurrency?: number
  signal?: AbortSignal
  acquireDownloadSlot?: (signal: AbortSignal) => Promise<() => void>
}

export async function prepareLarkInboundMessage(
  client: LarkRestClient,
  routed: LarkRoutedMessage,
  options: LarkInboundAttachmentsOptions = {}
): Promise<LarkPreparedInboundMessage> {
  const allSpecs = routed.attachments ?? []
  if (allSpecs.length === 0) {
    return { aborted: false, text: routed.text, inlineImages: [] }
  }
  if (options.signal?.aborted) {
    return { aborted: true, abortNotice: '', cancelledByHost: true, text: '', inlineImages: [] }
  }
  const now = options.now ?? Date.now
  const maxBytes = options.maxBytes ?? LARK_MAX_ATTACHMENT_BYTES
  const inlineImageLimit = options.maxInlineImageBytes ?? LARK_MAX_INLINE_IMAGE_BYTES
  const maxInlineImageTotalBytes =
    options.maxInlineImageTotalBytes ?? LARK_MAX_INLINE_IMAGE_TOTAL_BYTES
  const maxAttachments = options.maxAttachments ?? LARK_MAX_INBOUND_ATTACHMENTS
  const maxInlineImages = options.maxInlineImages ?? LARK_MAX_INLINE_IMAGES
  const budgetMs = options.budgetMs ?? LARK_ATTACHMENTS_BUDGET_MS
  const concurrency = Math.max(1, options.concurrency ?? LARK_ATTACHMENTS_CONCURRENCY)

  const selected = allSpecs.slice(0, maxAttachments)
  const omittedCount = Math.max(0, allSpecs.length - selected.length)
  const getStoreFile = createStoreResolver(options)
  const deadline = now() + budgetMs
  const budgetController = new AbortController()
  const timer = setTimeout(() => budgetController.abort(), budgetMs)
  timer.unref?.()
  const combinedSignal = options.signal
    ? AbortSignal.any([budgetController.signal, options.signal])
    : budgetController.signal

  const withDownloadSlot = async <T>(work: () => Promise<T>): Promise<T> => {
    if (!options.acquireDownloadSlot) {
      return work()
    }
    const release = await options.acquireDownloadSlot(combinedSignal)
    try {
      return await work()
    } finally {
      release()
    }
  }

  const downloadCover = async (
    coverKey: string,
    index: number
  ): Promise<StoredCover | undefined> => {
    const remainingMs = deadline - now()
    if (combinedSignal.aborted || remainingMs <= 0) {
      return undefined
    }
    try {
      const { bytes } = await withDownloadSlot(() =>
        client.downloadMessageResource({
          messageId: routed.event.messageId,
          fileKey: coverKey,
          type: 'image',
          maxBytes: Math.min(maxBytes, inlineImageLimit),
          timeoutMs: remainingMs,
          signal: combinedSignal
        })
      )
      if (options.signal?.aborted) {
        return undefined
      }
      const sig = detectImageFileSignature(bytes)
      if (!sig) {
        return undefined
      }
      const fileName = `video-cover-${index + 1}.${sig.extension}`
      const storePath = await (await getStoreFile())(fileName, bytes)
      return { storePath, fileName, byteLength: bytes.byteLength }
    } catch {
      return undefined
    }
  }

  const runOne = async (index: number): Promise<DownloadOutcome> => {
    const spec = selected[index]!
    const displayName = fallbackLarkAttachmentDisplayName(spec, index)
    const remainingMs = deadline - now()
    if (combinedSignal.aborted || remainingMs <= 0) {
      return { status: 'failed', displayName, reason: 'download timed out' }
    }
    try {
      const { bytes, contentType } = await withDownloadSlot(() =>
        client.downloadMessageResource({
          messageId: routed.event.messageId,
          fileKey: spec.fileKey,
          type: spec.resourceType,
          maxBytes,
          timeoutMs: remainingMs,
          signal: combinedSignal
        })
      )
      if (options.signal?.aborted) {
        return { status: 'failed', displayName, reason: 'cancelled' }
      }
      const imageSig =
        spec.kind === 'audio' || spec.kind === 'media' ? null : detectImageFileSignature(bytes)
      const fileName = resolveLarkAttachmentFileName(
        spec,
        index,
        bytes,
        contentType,
        imageSig?.extension ?? null
      )
      const storePath = await (await getStoreFile())(fileName, bytes)
      const durationSec =
        spec.durationMs !== undefined && spec.durationMs > 0
          ? Math.max(1, Math.round(spec.durationMs / 1_000))
          : undefined
      return {
        status: 'ok',
        spec,
        storePath,
        fileName,
        byteLength: bytes.byteLength,
        isVerifiedImage: imageSig !== null,
        durationSec
      }
    } catch (error) {
      if (error instanceof LarkAttachmentTooLargeError) {
        const fallbackCover =
          spec.kind === 'media' && spec.coverImageKey
            ? await downloadCover(spec.coverImageKey, index)
            : undefined
        return {
          status: 'skipped',
          displayName,
          reason: `exceeds ${formatLimitLabel(maxBytes)} limit`,
          ...(fallbackCover ? { fallbackCover } : {})
        }
      }
      return {
        status: 'failed',
        displayName,
        reason: describeDownloadFailure(error, combinedSignal)
      }
    }
  }

  const outcomes: DownloadOutcome[] = []
  let nextIndex = 0
  try {
    await Promise.all(
      Array.from({ length: Math.min(concurrency, selected.length) }, async () => {
        while (nextIndex < selected.length && !options.signal?.aborted) {
          const idx = nextIndex
          nextIndex += 1
          outcomes[idx] = await runOne(idx)
        }
      })
    )
  } finally {
    clearTimeout(timer)
  }

  if (options.signal?.aborted) {
    return { aborted: true, abortNotice: '', cancelledByHost: true, text: '', inlineImages: [] }
  }

  return finalizeLarkInboundOutcomes({
    routed,
    outcomes,
    omittedCount,
    inlineImageLimit,
    maxInlineImageTotalBytes,
    maxInlineImages,
    now
  })
}

/** Prepares inbound attachments or replies with an explicit error when an attachment-only message fails completely. */
export async function prepareOrNotifyLarkInbound(
  client: LarkRestClient,
  routed: LarkRoutedMessage,
  options: LarkInboundAttachmentsOptions = {}
): Promise<string | null> {
  const prepared = await prepareLarkInboundMessage(client, routed, options)
  if (prepared.aborted) {
    if (!prepared.cancelledByHost && !options.signal?.aborted && prepared.abortNotice) {
      await replyLarkText(client, routed.event.messageId, prepared.abortNotice)
    }
    return null
  }
  return prepared.text
}
