// TOCTOU-safe outbound file validation and Feishu/Lark spec-compliant image/file upload helpers.
import { constants as fsConstants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { basename, isAbsolute, relative } from 'node:path'
import { detectImageFileSignature } from '../../shared/file-content/image-file-signature'
import { LarkApiError } from './lark-http-transport'
import type { ResolvedLarkDestination } from './lark-proactive-target'
import type { LarkRestClient } from './lark-rest-client'

export const LARK_OUTBOUND_MAX_FILE_BYTES = 20 * 1024 * 1024
export const LARK_OUTBOUND_MAX_IMAGE_BYTES = 10 * 1024 * 1024

export type LarkLowLevelDestination =
  | { kind: 'send'; receiveIdType: 'open_id' | 'chat_id'; receiveId: string }
  | { kind: 'reply'; messageId: string; replyInThread: boolean }

export type LarkOutboundFileBytes = {
  fileName: string
  bytes: Buffer
}

export type LarkOutboundUploadedFile = {
  fileName: string
  kind: 'image' | 'file'
  key: string
  messageId: string
}

export type PreparedOutboundFile = {
  fileName: string
  bytes: Buffer
  isImage: boolean
  /** Always 'stream' paired with msg_type 'file' to avoid Feishu 230055 on mp4/opus. */
  fileType: 'stream'
}

function isReplyInThreadRejection(error: unknown): boolean {
  return (
    error instanceof LarkApiError &&
    error.httpStatus >= 400 &&
    error.httpStatus < 500 &&
    error.httpStatus !== 429 &&
    error.httpStatus !== 401
  )
}

export function toLarkLowLevelDestination(
  destination: ResolvedLarkDestination,
  replyTo?: string
): LarkLowLevelDestination {
  if (replyTo) {
    return { kind: 'reply', messageId: replyTo, replyInThread: false }
  }
  if (destination.kind === 'thread') {
    return { kind: 'reply', messageId: destination.replyToMessageId, replyInThread: true }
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
    if (!destination.replyInThread || !isReplyInThreadRejection(error)) {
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

function isWithinRoot(realTarget: string, realRoot: string): boolean {
  const rel = relative(realRoot, realTarget)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

async function resolveExistingRealRoots(roots: readonly string[]): Promise<string[]> {
  const resolved: string[] = []
  for (const root of roots) {
    try {
      resolved.push(await realpath(root))
    } catch {
      // Non-existent optional root (e.g. uncreated chat-scratch folder) cannot contain files.
    }
  }
  return resolved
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
  // Official Feishu limits: images <= 10 MiB use uploadImage + msg_type 'image';
  // 10~20 MiB images and all non-image files (including .mp4/.opus) use stream + msg_type 'file'.
  const isImage =
    detectImageFileSignature(bytes) !== null && bytes.byteLength <= LARK_OUTBOUND_MAX_IMAGE_BYTES
  return { fileName: cleanName, bytes, isImage, fileType: 'stream' }
}

/** Reads a single local path without following symlinks and verifies stat + bounded read on the same fd. */
async function readSafeHostOutboundFile(
  filePath: string,
  realRoots: readonly string[] | null
): Promise<PreparedOutboundFile> {
  let linkInfo
  try {
    linkInfo = await lstat(filePath)
  } catch {
    throw new Error(`Attachment file does not exist or cannot be read: ${filePath}`)
  }
  if (linkInfo.isSymbolicLink()) {
    throw new Error(`Refused to read symbolic link attachment: ${filePath}`)
  }
  if (!linkInfo.isFile()) {
    throw new Error(`Attachment path is not a regular file: ${filePath}`)
  }
  let realFile: string
  try {
    realFile = await realpath(filePath)
  } catch {
    throw new Error(`Attachment file does not exist or cannot be read: ${filePath}`)
  }
  if (realRoots !== null) {
    if (realRoots.length === 0 || !realRoots.some((root) => isWithinRoot(realFile, root))) {
      throw new Error(
        `Refused to read attachment outside allowed bot workspace/scratch/attachment directories: ${filePath}`
      )
    }
  }
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  const handle = await open(realFile, flags).catch((error: unknown) => {
    const code = error instanceof Error && 'code' in error ? String(error.code) : ''
    if (code === 'ELOOP') {
      throw new Error(`Refused to read symbolic link attachment: ${filePath}`)
    }
    throw new Error(`Attachment file does not exist or cannot be read: ${filePath}`)
  })
  try {
    const fdStat = await handle.stat()
    if (!fdStat.isFile()) {
      throw new Error(`Attachment path is not a regular file: ${filePath}`)
    }
    if (fdStat.size === 0) {
      throw new Error(
        `Attachment "${basename(filePath)}" is empty (0 bytes) and cannot be uploaded to Feishu / Lark.`
      )
    }
    if (fdStat.size > LARK_OUTBOUND_MAX_FILE_BYTES) {
      throw new Error(
        `Attachment "${basename(filePath)}" exceeds the 20 MiB Feishu / Lark upload limit.`
      )
    }
    // Bounded read from the exact same handle prevents TOCTOU replacement or unbounded growth.
    const maxRead = LARK_OUTBOUND_MAX_FILE_BYTES + 1
    const chunks: Buffer[] = []
    let total = 0
    while (total < maxRead) {
      const chunkSize = Math.min(64 * 1024, maxRead - total)
      const buf = Buffer.allocUnsafe(chunkSize)
      const { bytesRead } = await handle.read(buf, 0, chunkSize, null)
      if (bytesRead === 0) {
        break
      }
      chunks.push(buf.subarray(0, bytesRead))
      total += bytesRead
    }
    if (total > LARK_OUTBOUND_MAX_FILE_BYTES) {
      throw new Error(
        `Attachment "${basename(filePath)}" exceeds the 20 MiB Feishu / Lark upload limit.`
      )
    }
    return classifyOutboundBytes(basename(filePath), Buffer.concat(chunks, total))
  } finally {
    await handle.close()
  }
}

export async function prepareOutboundFiles(
  filePaths: readonly string[],
  options: {
    files?: readonly LarkOutboundFileBytes[]
    allowedRoots?: readonly string[]
  } = {}
): Promise<PreparedOutboundFile[]> {
  const prepared: PreparedOutboundFile[] = []
  for (const file of options.files ?? []) {
    prepared.push(classifyOutboundBytes(file.fileName, file.bytes))
  }
  if (filePaths.length > 0) {
    const realRoots =
      options.allowedRoots !== undefined
        ? await resolveExistingRealRoots(options.allowedRoots)
        : null
    for (const filePath of filePaths) {
      prepared.push(await readSafeHostOutboundFile(filePath, realRoots))
    }
  }
  return prepared
}

export async function uploadAndPostOutboundFiles(input: {
  client: Pick<LarkRestClient, 'uploadImage' | 'uploadFile'>
  files: readonly PreparedOutboundFile[]
  replyId?: string
  alreadyDelivered?: Map<number, LarkOutboundUploadedFile>
  post: (
    msgType: 'image' | 'file',
    content: Record<string, unknown>,
    uuid?: string
  ) => Promise<string>
}): Promise<LarkOutboundUploadedFile[]> {
  const uploadedFiles: LarkOutboundUploadedFile[] = []
  for (const [index, file] of input.files.entries()) {
    const cached = input.alreadyDelivered?.get(index)
    if (cached) {
      uploadedFiles.push(cached)
      continue
    }
    const uuid = input.replyId ? `${input.replyId}:att:${index}` : undefined
    let record: LarkOutboundUploadedFile
    if (file.isImage) {
      const uploaded = await input.client.uploadImage({
        bytes: file.bytes,
        fileName: file.fileName
      })
      if (!uploaded.imageKey) {
        throw new Error(`Feishu / Lark image upload returned no image_key for "${file.fileName}".`)
      }
      const messageId = await input.post('image', { image_key: uploaded.imageKey }, uuid)
      record = {
        fileName: file.fileName,
        kind: 'image',
        key: uploaded.imageKey,
        messageId
      }
    } else {
      const uploaded = await input.client.uploadFile({
        fileName: file.fileName,
        fileType: file.fileType,
        bytes: file.bytes
      })
      if (!uploaded.fileKey) {
        throw new Error(`Feishu / Lark file upload returned no file_key for "${file.fileName}".`)
      }
      const messageId = await input.post('file', { file_key: uploaded.fileKey }, uuid)
      record = {
        fileName: file.fileName,
        kind: 'file',
        key: uploaded.fileKey,
        messageId
      }
    }
    input.alreadyDelivered?.set(index, record)
    uploadedFiles.push(record)
  }
  return uploadedFiles
}
