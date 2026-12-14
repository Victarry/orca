// Store resolution and outcome formatting for inbound Feishu/Lark attachments.
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { registerLarkMessageImages } from './lark-asker-images'
import { formatLarkAttachmentReference } from './lark-attachment-sniff'
import { LarkApiError } from './lark-http-transport'
import { larkMessageRef, type LarkInboundAttachmentSpec } from './lark-message-text'
import type { LarkRoutedMessage } from './lark-router-types'

export type LarkAttachmentStoreFn = (name: string, bytes: Buffer) => Promise<string>

export type LarkPreparedInboundMessage =
  | { aborted: true; abortNotice: string; cancelledByHost?: true; text: ''; inlineImages: [] }
  | { aborted: false; text: string; inlineImages: string[] }

export type StoredCover = { storePath: string; fileName: string; byteLength: number }

export type DownloadOutcome =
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

export function formatLimitLabel(maxBytes: number): string {
  const mib = maxBytes / (1024 * 1024)
  return Number.isInteger(mib) ? `${mib} MiB` : `${maxBytes} bytes`
}

export function describeDownloadFailure(error: unknown, signal: AbortSignal): string {
  if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
    return 'download timed out'
  }
  return error instanceof LarkApiError ? `HTTP ${error.httpStatus}` : 'download failed'
}

export function createStoreResolver(options: {
  storeFile?: LarkAttachmentStoreFn
  ensureHostChat?: () => Promise<unknown> | undefined
}): () => Promise<LarkAttachmentStoreFn> {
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

export function finalizeLarkInboundOutcomes(input: {
  routed: LarkRoutedMessage
  outcomes: readonly (DownloadOutcome | undefined)[]
  omittedCount: number
  inlineImageLimit: number
  maxInlineImageTotalBytes: number
  maxInlineImages: number
  now: () => number
}): LarkPreparedInboundMessage {
  const inlineImages: { path: string; name: string }[] = []
  const fileLines: string[] = []
  const statusLines: string[] = []
  let remainingInlineImageBytes = input.maxInlineImageTotalBytes
  let succeededCount = 0

  const allocateInlineOrFile = (
    item: { path: string; name: string; byteLength: number },
    suffix = ''
  ): void => {
    if (
      item.byteLength <= input.inlineImageLimit &&
      item.byteLength <= remainingInlineImageBytes &&
      inlineImages.length < input.maxInlineImages
    ) {
      inlineImages.push({ path: item.path, name: item.name })
      remainingInlineImageBytes -= item.byteLength
    } else {
      fileLines.push(`${formatLarkAttachmentReference(item.path)}${suffix}`)
    }
  }

  for (const outcome of input.outcomes) {
    if (!outcome) {
      continue
    }
    if (outcome.status === 'ok') {
      succeededCount += 1
      const suffix =
        outcome.durationSec !== undefined
          ? ` (${outcome.spec.kind === 'audio' ? 'audio' : 'video'}, ${outcome.durationSec}s)`
          : ''
      if (outcome.isVerifiedImage) {
        allocateInlineOrFile(
          { path: outcome.storePath, name: outcome.fileName, byteLength: outcome.byteLength },
          suffix
        )
      } else {
        fileLines.push(`${formatLarkAttachmentReference(outcome.storePath)}${suffix}`)
      }
    } else if (outcome.status === 'skipped') {
      statusLines.push(`[attachment skipped: ${outcome.displayName} (${outcome.reason})]`)
      if (outcome.fallbackCover) {
        succeededCount += 1
        allocateInlineOrFile({
          path: outcome.fallbackCover.storePath,
          name: outcome.fallbackCover.fileName,
          byteLength: outcome.fallbackCover.byteLength
        })
      }
    } else {
      statusLines.push(`[attachment failed: ${outcome.displayName} (${outcome.reason})]`)
    }
  }
  if (input.omittedCount > 0) {
    statusLines.push(
      `[+${input.omittedCount} more ${input.omittedCount === 1 ? 'attachment' : 'attachments'} omitted]`
    )
  }

  const baseText = input.routed.text.trim()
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
      larkMessageRef(
        input.routed.app.appId,
        input.routed.event.chatId,
        input.routed.event.messageId
      ),
      inlinePaths,
      input.now()
    )
  }

  const parts = [baseText, fileLines.join('\n'), statusLines.join('\n')].filter(Boolean)
  if (parts.length === 0) {
    parts.push(inlineImages.map((img) => `[image: ${img.name}]`).join('\n'))
  }
  return { aborted: false, text: parts.join('\n\n'), inlineImages: inlinePaths }
}
