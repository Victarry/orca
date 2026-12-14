// Downloads, sniffs, and stores inbound Feishu/Lark attachments with bounded concurrency, caps, and degradation.
import { detectImageFileSignature } from '../../shared/file-content/image-file-signature'
import {
  MAX_ASKER_IMAGE_BYTES,
  MAX_ASKER_IMAGES
} from '../external-conversations/connector-asker-images'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { PI_UNSHRUNK_IMAGE_LIMITS } from '../pi/rpc/prompts/rpc-prompt'
import { registerLarkMessageImages } from './lark-asker-images'
import { replyLarkText } from './lark-bridge-delivery'
import {
  fallbackLarkAttachmentDisplayName,
  formatLarkAttachmentReference,
  resolveLarkAttachmentFileName,
  sanitizeLarkAttachmentName
} from './lark-attachment-sniff'
import { LarkApiError, LarkAttachmentTooLargeError } from './lark-http-transport'
import { larkMessageRef, type LarkInboundAttachmentSpec } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'

export { formatLarkAttachmentReference, sanitizeLarkAttachmentName }

export const LARK_MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
export const LARK_MAX_INLINE_IMAGE_BYTES = MAX_ASKER_IMAGE_BYTES
export const LARK_MAX_INBOUND_ATTACHMENTS = 6
export const LARK_MAX_INLINE_IMAGES = MAX_ASKER_IMAGES
export const LARK_ATTACHMENTS_BUDGET_MS = 25_000
export const LARK_ATTACHMENTS_CONCURRENCY = 2

export type LarkAttachmentStoreFn = (name: string, bytes: Buffer) => Promise<string>

export type LarkInboundAttachmentsOptions = {
  storeFile?: LarkAttachmentStoreFn
  ensureHostChat?: () => Promise<unknown> | undefined
  now?: () => number
  maxBytes?: number
  maxInlineImageBytes?: number
  maxAttachments?: number
  maxInlineImages?: number
  budgetMs?: number
  concurrency?: number
}

export type LarkPreparedInboundMessage =
  | { aborted: true; abortNotice: string; text: ''; inlineImages: [] }
  | { aborted: false; text: string; inlineImages: string[] }

type StoredCover = { storePath: string; fileName: string; byteLength: number }

type DownloadOutcome =
  | {
      status: 'ok'
      spec: LarkInboundAttachmentSpec
      storePath: string
      fileName: string
      byteLength: number
      isVerifiedImage: boolean
      durationSec?: number
    }
  | { status: 'skipped'; displayName: string; reason: string; fallbackCover?: StoredCover }
  | { status: 'failed'; displayName: string; reason: string }

function formatLimitLabel(maxBytes: number): string {
  const mib = maxBytes / (1024 * 1024)
  return Number.isInteger(mib) ? `${mib} MiB` : `${maxBytes} bytes`
}

function describeDownloadFailure(error: unknown, signal: AbortSignal): string {
  if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
    return 'download timed out'
  }
  return error instanceof LarkApiError ? `HTTP ${error.httpStatus}` : 'download failed'
}

function createStoreResolver(
  options: LarkInboundAttachmentsOptions
): () => Promise<LarkAttachmentStoreFn> {
  let cached: Promise<LarkAttachmentStoreFn> | null = null
  return () => {
    if (options.storeFile) {
      return Promise.resolve(options.storeFile)
    }
    if (!cached) {
      cached = (async () => {
        let store = getAgentSessionAttachmentStore()
        if (!store && options.ensureHostChat) {
          await options.ensureHostChat()?.catch(() => undefined)
          store = getAgentSessionAttachmentStore()
        }
        if (!store) {
          throw new Error('attachment store unavailable')
        }
        return (name: string, bytes: Buffer) => store.storeFile(name, bytes)
      })()
    }
    return cached
  }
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
  const now = options.now ?? Date.now
  const maxBytes = options.maxBytes ?? LARK_MAX_ATTACHMENT_BYTES
  const configuredInlineMax = options.maxInlineImageBytes ?? LARK_MAX_INLINE_IMAGE_BYTES
  const inlineImageLimit =
    routed.bot.agent === 'pi'
      ? Math.min(configuredInlineMax, PI_UNSHRUNK_IMAGE_LIMITS.image)
      : configuredInlineMax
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

  const downloadCover = async (
    coverKey: string,
    index: number
  ): Promise<StoredCover | undefined> => {
    const remainingMs = deadline - now()
    if (budgetController.signal.aborted || remainingMs <= 0) {
      return undefined
    }
    try {
      const { bytes } = await client.downloadMessageResource({
        messageId: routed.event.messageId,
        fileKey: coverKey,
        type: 'image',
        maxBytes: Math.min(maxBytes, inlineImageLimit),
        timeoutMs: remainingMs,
        signal: budgetController.signal
      })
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
    if (budgetController.signal.aborted || remainingMs <= 0) {
      return { status: 'failed', displayName, reason: 'download timed out' }
    }
    try {
      const { bytes, contentType } = await client.downloadMessageResource({
        messageId: routed.event.messageId,
        fileKey: spec.fileKey,
        type: spec.resourceType,
        maxBytes,
        timeoutMs: remainingMs,
        signal: budgetController.signal
      })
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
        reason: describeDownloadFailure(error, budgetController.signal)
      }
    }
  }

  const outcomes: DownloadOutcome[] = []
  let nextIndex = 0
  try {
    await Promise.all(
      Array.from({ length: Math.min(concurrency, selected.length) }, async () => {
        while (nextIndex < selected.length) {
          const idx = nextIndex
          nextIndex += 1
          outcomes[idx] = await runOne(idx)
        }
      })
    )
  } finally {
    clearTimeout(timer)
  }

  const inlineImages: { path: string; name: string }[] = []
  const fileLines: string[] = []
  const statusLines: string[] = []
  let succeededCount = 0

  for (const outcome of outcomes) {
    if (outcome.status === 'ok') {
      succeededCount += 1
      if (
        outcome.isVerifiedImage &&
        outcome.byteLength <= inlineImageLimit &&
        inlineImages.length < maxInlineImages
      ) {
        inlineImages.push({ path: outcome.storePath, name: outcome.fileName })
      } else {
        const suffix =
          outcome.durationSec !== undefined
            ? ` (${outcome.spec.kind === 'audio' ? 'audio' : 'video'}, ${outcome.durationSec}s)`
            : ''
        fileLines.push(`${formatLarkAttachmentReference(outcome.storePath)}${suffix}`)
      }
    } else if (outcome.status === 'skipped') {
      statusLines.push(`[attachment skipped: ${outcome.displayName} (${outcome.reason})]`)
      if (outcome.fallbackCover) {
        succeededCount += 1
        if (
          outcome.fallbackCover.byteLength <= inlineImageLimit &&
          inlineImages.length < maxInlineImages
        ) {
          inlineImages.push({
            path: outcome.fallbackCover.storePath,
            name: outcome.fallbackCover.fileName
          })
        } else {
          fileLines.push(formatLarkAttachmentReference(outcome.fallbackCover.storePath))
        }
      }
    } else {
      statusLines.push(`[attachment failed: ${outcome.displayName} (${outcome.reason})]`)
    }
  }
  if (omittedCount > 0) {
    statusLines.push(
      `[+${omittedCount} more ${omittedCount === 1 ? 'attachment' : 'attachments'} omitted]`
    )
  }

  const baseText = routed.text.trim()
  if (!baseText && succeededCount === 0) {
    const details = statusLines
      .map((line) => line.replace(/^\[attachment (?:skipped|failed): |\]$/g, ''))
      .join('; ')
    return {
      aborted: true,
      abortNotice: `Couldn't process the attachment(s): ${details || 'download failed'}.`,
      text: '',
      inlineImages: []
    }
  }

  const inlinePaths = inlineImages.map((img) => img.path)
  if (inlinePaths.length > 0) {
    registerLarkMessageImages(
      larkMessageRef(routed.app.appId, routed.event.chatId, routed.event.messageId),
      inlinePaths,
      now()
    )
  }

  const parts = [baseText, fileLines.join('\n'), statusLines.join('\n')].filter(Boolean)
  if (parts.length === 0) {
    parts.push(inlineImages.map((img) => `[image: ${img.name}]`).join('\n'))
  }
  return { aborted: false, text: parts.join('\n\n'), inlineImages: inlinePaths }
}

/** Prepares inbound attachments or replies with an explicit error when an attachment-only message fails completely. */
export async function prepareOrNotifyLarkInbound(
  client: LarkRestClient,
  routed: LarkRoutedMessage,
  options: LarkInboundAttachmentsOptions = {}
): Promise<string | null> {
  const prepared = await prepareLarkInboundMessage(client, routed, options)
  if (prepared.aborted) {
    await replyLarkText(client, routed.event.messageId, prepared.abortNotice)
    return null
  }
  return prepared.text
}
