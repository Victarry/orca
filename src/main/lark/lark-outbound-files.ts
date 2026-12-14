// Async local file validation and Feishu/Lark outbound image/file upload helpers.
import { readFile, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { detectImageFileSignature } from '../../shared/file-content/image-file-signature'
import { LarkApiError } from './lark-http-transport'
import type { ResolvedLarkDestination } from './lark-proactive-target'
import type { LarkRestClient } from './lark-rest-client'

export type LarkLowLevelDestination =
  | { kind: 'send'; receiveIdType: 'open_id' | 'chat_id'; receiveId: string }
  | { kind: 'reply'; messageId: string; replyInThread: boolean }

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

export const LARK_OUTBOUND_MAX_FILE_BYTES = 20 * 1024 * 1024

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
  fileType: 'stream' | 'opus' | 'mp4' | 'pdf' | 'doc' | 'xls' | 'ppt'
}

const FILE_TYPE_BY_EXT: Readonly<
  Record<string, 'stream' | 'opus' | 'mp4' | 'pdf' | 'doc' | 'xls' | 'ppt'>
> = {
  '.opus': 'opus',
  '.mp4': 'mp4',
  '.pdf': 'pdf',
  '.doc': 'doc',
  '.docx': 'doc',
  '.xls': 'xls',
  '.xlsx': 'xls',
  '.ppt': 'ppt',
  '.pptx': 'ppt'
}

function larkUploadFileType(
  fileName: string
): 'stream' | 'opus' | 'mp4' | 'pdf' | 'doc' | 'xls' | 'ppt' {
  return FILE_TYPE_BY_EXT[extname(fileName).toLowerCase()] ?? 'stream'
}

export async function prepareOutboundFiles(
  filePaths: readonly string[]
): Promise<PreparedOutboundFile[]> {
  const prepared: PreparedOutboundFile[] = []
  for (const filePath of filePaths) {
    let info
    try {
      info = await stat(filePath)
    } catch {
      throw new Error(`Attachment file does not exist or cannot be read: ${filePath}`)
    }
    if (!info.isFile()) {
      throw new Error(`Attachment path is not a regular file: ${filePath}`)
    }
    if (info.size > LARK_OUTBOUND_MAX_FILE_BYTES) {
      throw new Error(
        `Attachment "${basename(filePath)}" exceeds the 20 MiB Feishu / Lark upload limit.`
      )
    }
    const bytes = await readFile(filePath)
    if (bytes.length > LARK_OUTBOUND_MAX_FILE_BYTES) {
      throw new Error(
        `Attachment "${basename(filePath)}" exceeds the 20 MiB Feishu / Lark upload limit.`
      )
    }
    const fileName = basename(filePath)
    const isImage = detectImageFileSignature(bytes) !== null
    prepared.push({ fileName, bytes, isImage, fileType: larkUploadFileType(fileName) })
  }
  return prepared
}

export async function uploadAndPostOutboundFiles(input: {
  client: Pick<LarkRestClient, 'uploadImage' | 'uploadFile'>
  files: readonly PreparedOutboundFile[]
  replyId?: string
  post: (
    msgType: 'image' | 'file',
    content: Record<string, unknown>,
    uuid?: string
  ) => Promise<string>
}): Promise<LarkOutboundUploadedFile[]> {
  const uploadedFiles: LarkOutboundUploadedFile[] = []
  for (const [index, file] of input.files.entries()) {
    const uuid = input.replyId ? `${input.replyId}:att:${index}` : undefined
    if (file.isImage) {
      const uploaded = await input.client.uploadImage({
        bytes: file.bytes,
        fileName: file.fileName
      })
      if (!uploaded.imageKey) {
        throw new Error(`Feishu / Lark image upload returned no image_key for "${file.fileName}".`)
      }
      const messageId = await input.post('image', { image_key: uploaded.imageKey }, uuid)
      uploadedFiles.push({
        fileName: file.fileName,
        kind: 'image',
        key: uploaded.imageKey,
        messageId
      })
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
      uploadedFiles.push({
        fileName: file.fileName,
        kind: 'file',
        key: uploaded.fileKey,
        messageId
      })
    }
  }
  return uploadedFiles
}
