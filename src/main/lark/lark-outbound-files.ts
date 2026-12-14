// TOCTOU-safe outbound file validation, Feishu image dimension downgrade, and pre-upload helpers.
import { basename, resolve } from 'node:path'
import { detectImageFileSignature } from '../../shared/file-content/image-file-signature'
import { readLarkFileWithinAnchoredRoots } from '../../shared/lark/lark-safe-file-read'
import { LarkApiError } from './lark-http-transport'
import {
  isWithinFeishuImageDimensionLimits,
  parseLarkImageDimensions
} from './lark-image-dimensions'
import type { ResolvedLarkDestination } from './lark-proactive-target'
import type { LarkRestClient } from './lark-rest-client'

export const LARK_OUTBOUND_MAX_FILE_BYTES = 20 * 1024 * 1024
export const LARK_OUTBOUND_MAX_TOTAL_BYTES = 20 * 1024 * 1024
export const LARK_OUTBOUND_MAX_IMAGE_BYTES = 10 * 1024 * 1024

export type LarkLowLevelDestination =
  | { kind: 'send'; receiveIdType: 'open_id' | 'chat_id'; receiveId: string }
  | { kind: 'reply'; messageId: string; replyInThread: boolean; strictThread?: boolean }

export type LarkOutboundFileBytes = {
  fileName: string
  bytes: Buffer
}

export type LarkUploadedMediaRef = {
  fileName: string
  kind: 'image' | 'file'
  key: string
}

export type LarkOutboundUploadedFile = LarkUploadedMediaRef & {
  messageId: string
}

export type PreparedOutboundFile = {
  fileName: string
  bytes: Buffer
  isImage: boolean
  /** Always 'stream' paired with msg_type 'file' to avoid Feishu 230055 on mp4/opus. */
  fileType: 'stream'
}

function isRecoverableClient4xx(error: unknown): boolean {
  return (
    error instanceof LarkApiError &&
    error.httpStatus >= 400 &&
    error.httpStatus < 500 &&
    error.httpStatus !== 429 &&
    error.httpStatus !== 401 &&
    error.httpStatus !== 403
  )
}

export function toLarkLowLevelDestination(
  destination: ResolvedLarkDestination,
  replyTo?: string
): LarkLowLevelDestination {
  if (replyTo) {
    if (destination.kind === 'thread') {
      return {
        kind: 'reply',
        messageId: replyTo,
        replyInThread: true,
        strictThread: destination.strictThread === true
      }
    }
    return { kind: 'reply', messageId: replyTo, replyInThread: false }
  }
  if (destination.kind === 'thread') {
    return {
      kind: 'reply',
      messageId: destination.replyToMessageId,
      replyInThread: true,
      strictThread: destination.strictThread === true
    }
  }
  return {
    kind: 'send',
    receiveIdType: destination.receiveIdType,
    receiveId: destination.receiveId
  }
}

export async function postLarkOutboundMessage(
  client: Pick<LarkRestClient, 'sendMessage' | 'replyMessage'>,
  destination: LarkLowLevelDestination,
  msgType: 'text' | 'interactive' | 'image' | 'file',
  content: Record<string, unknown>,
  uuid?: string
): Promise<string> {
  if (destination.kind === 'send') {
    const res = await client.sendMessage({
      receiveIdType: destination.receiveIdType,
      receiveId: destination.receiveId,
      msgType,
      content,
      ...(uuid ? { uuid } : {})
    })
    return res.messageId
  }
  try {
    const res = await client.replyMessage({
      messageId: destination.messageId,
      msgType,
      content,
      replyInThread: destination.replyInThread,
      ...(uuid ? { uuid } : {})
    })
    return res.messageId
  } catch (error) {
    if (destination.strictThread || !destination.replyInThread || !isRecoverableClient4xx(error)) {
      throw error
    }
    const fallback = await client.replyMessage({
      messageId: destination.messageId,
      msgType,
      content,
      replyInThread: false,
      ...(uuid ? { uuid } : {})
    })
    return fallback.messageId
  }
}

function classifyOutboundBytes(fileName: string, bytes: Buffer): PreparedOutboundFile {
  const cleanName = basename(fileName) || 'attachment'
  if (bytes.byteLength === 0) {
    throw new Error(
      `Attachment "${cleanName}" is empty (0 bytes) and cannot be uploaded to Feishu / Lark.`
    )
  }
  if (bytes.byteLength > LARK_OUTBOUND_MAX_FILE_BYTES) {
    throw new Error(`Attachment "${cleanName}" exceeds the 20 MiB Feishu / Lark upload limit.`)
  }
  let isImage =
    detectImageFileSignature(bytes) !== null && bytes.byteLength <= LARK_OUTBOUND_MAX_IMAGE_BYTES
  if (isImage) {
    const dims = parseLarkImageDimensions(bytes)
    if (dims && !isWithinFeishuImageDimensionLimits(dims)) {
      isImage = false
    }
  }
  return { fileName: cleanName, bytes, isImage, fileType: 'stream' }
}

export async function prepareOutboundFiles(
  filePaths: readonly string[],
  options: {
    files?: readonly LarkOutboundFileBytes[]
    allowedRoots?: readonly string[]
  } = {}
): Promise<PreparedOutboundFile[]> {
  const prepared: PreparedOutboundFile[] = []
  let totalBytes = 0
  for (const file of options.files ?? []) {
    const classified = classifyOutboundBytes(file.fileName, file.bytes)
    totalBytes += classified.bytes.byteLength
    if (totalBytes > LARK_OUTBOUND_MAX_TOTAL_BYTES) {
      throw new Error('Combined Feishu / Lark attachments exceed the 20 MiB per-send limit.')
    }
    prepared.push(classified)
  }
  for (const filePath of filePaths) {
    const read = await readLarkFileWithinAnchoredRoots({
      rawPath: filePath,
      resolvedPath: resolve(filePath),
      anchoredRoots: options.allowedRoots,
      requireAnchored: options.allowedRoots !== undefined,
      maxBytes: LARK_OUTBOUND_MAX_FILE_BYTES
    })
    const classified = classifyOutboundBytes(read.fileName, read.bytes)
    totalBytes += classified.bytes.byteLength
    if (totalBytes > LARK_OUTBOUND_MAX_TOTAL_BYTES) {
      throw new Error('Combined Feishu / Lark attachments exceed the 20 MiB per-send limit.')
    }
    prepared.push(classified)
  }
  return prepared
}

/** Uploads every attachment BEFORE any visible text card is sent; downgrades rejected images to stream files. */
export async function uploadPreparedOutboundFiles(input: {
  client: Pick<LarkRestClient, 'uploadImage' | 'uploadFile'>
  files: readonly PreparedOutboundFile[]
  alreadyUploaded?: Map<number, LarkUploadedMediaRef>
  alreadyDelivered?: Map<number, LarkOutboundUploadedFile>
}): Promise<LarkUploadedMediaRef[]> {
  const refs: LarkUploadedMediaRef[] = []
  for (const [index, file] of input.files.entries()) {
    const delivered = input.alreadyDelivered?.get(index)
    if (delivered) {
      refs.push({ fileName: delivered.fileName, kind: delivered.kind, key: delivered.key })
      continue
    }
    const cached = input.alreadyUploaded?.get(index)
    if (cached) {
      refs.push(cached)
      continue
    }
    let uploadedRef: LarkUploadedMediaRef | null = null
    if (file.isImage) {
      try {
        const uploaded = await input.client.uploadImage({
          bytes: file.bytes,
          fileName: file.fileName
        })
        if (!uploaded.imageKey) {
          throw new Error(
            `Feishu / Lark image upload returned no image_key for "${file.fileName}".`
          )
        }
        uploadedRef = { fileName: file.fileName, kind: 'image', key: uploaded.imageKey }
      } catch (error) {
        if (!isRecoverableClient4xx(error)) {
          throw error
        }
        // Feishu rejected the image spec/dimensions -> automatically downgrade to stream file upload.
      }
    }
    if (!uploadedRef) {
      const uploaded = await input.client.uploadFile({
        fileName: file.fileName,
        fileType: file.fileType,
        bytes: file.bytes
      })
      if (!uploaded.fileKey) {
        throw new Error(`Feishu / Lark file upload returned no file_key for "${file.fileName}".`)
      }
      uploadedRef = { fileName: file.fileName, kind: 'file', key: uploaded.fileKey }
    }
    input.alreadyUploaded?.set(index, uploadedRef)
    refs.push(uploadedRef)
  }
  return refs
}

/** Posts already-uploaded attachment refs, skipping any index recorded in `alreadyDelivered`. */
export async function postUploadedOutboundFiles(input: {
  uploaded: readonly LarkUploadedMediaRef[]
  replyId?: string
  alreadyDelivered?: Map<number, LarkOutboundUploadedFile>
  post: (
    msgType: 'image' | 'file',
    content: Record<string, unknown>,
    uuid?: string
  ) => Promise<string>
}): Promise<LarkOutboundUploadedFile[]> {
  const delivered: LarkOutboundUploadedFile[] = []
  for (const [index, ref] of input.uploaded.entries()) {
    const cached = input.alreadyDelivered?.get(index)
    if (cached) {
      delivered.push(cached)
      continue
    }
    const uuid = input.replyId ? `${input.replyId}:att:${index}` : undefined
    const content = ref.kind === 'image' ? { image_key: ref.key } : { file_key: ref.key }
    const messageId = await input.post(ref.kind, content, uuid)
    const record: LarkOutboundUploadedFile = { ...ref, messageId }
    input.alreadyDelivered?.set(index, record)
    delivered.push(record)
  }
  return delivered
}

export async function uploadAndPostOutboundFiles(input: {
  client: Pick<LarkRestClient, 'uploadImage' | 'uploadFile'>
  files: readonly PreparedOutboundFile[]
  replyId?: string
  alreadyUploaded?: Map<number, LarkUploadedMediaRef>
  alreadyDelivered?: Map<number, LarkOutboundUploadedFile>
  post: (
    msgType: 'image' | 'file',
    content: Record<string, unknown>,
    uuid?: string
  ) => Promise<string>
}): Promise<LarkOutboundUploadedFile[]> {
  const uploaded = await uploadPreparedOutboundFiles(input)
  return postUploadedOutboundFiles({
    uploaded,
    replyId: input.replyId,
    alreadyDelivered: input.alreadyDelivered,
    post: input.post
  })
}
