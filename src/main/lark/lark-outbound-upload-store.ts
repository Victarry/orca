// Bounded in-memory chunk staging store for cross-machine and large (<=20 MiB) Lark CLI attachments.
import {
  LARK_CLI_MAX_CHUNK_BYTES,
  LARK_CLI_MAX_FILE_BYTES
} from '../../shared/rpc-contract/bots-lark-cli-params'

const MAX_CONCURRENT_UPLOADS = 16
const MAX_TOTAL_STAGED_BYTES = 64 * 1024 * 1024
const UPLOAD_IDLE_TTL_MS = 5 * 60 * 1_000

type StagedUpload = {
  ownerKey: string
  fileName: string
  totalBytes: number
  receivedBytes: number
  chunks: Buffer[]
  updatedAt: number
}

const stagedUploads = new Map<string, StagedUpload>()
let totalStagedBytes = 0

function removeUpload(uploadId: string): void {
  const existing = stagedUploads.get(uploadId)
  if (!existing) {
    return
  }
  totalStagedBytes = Math.max(0, totalStagedBytes - existing.receivedBytes)
  stagedUploads.delete(uploadId)
}

function pruneExpired(now: number): void {
  const cutoff = now - UPLOAD_IDLE_TTL_MS
  for (const [id, entry] of stagedUploads) {
    if (entry.updatedAt < cutoff) {
      removeUpload(id)
    }
  }
}

export function stageLarkOutboundUploadChunk(input: {
  ownerKey: string
  uploadId: string
  fileName: string
  totalBytes: number
  offset: number
  contentBase64: string
  now?: number
}): { uploadId: string; receivedBytes: number; complete: boolean } {
  const now = input.now ?? Date.now()
  pruneExpired(now)
  if (input.totalBytes <= 0) {
    throw new Error(`Attachment "${input.fileName}" is empty (0 bytes) and cannot be uploaded.`)
  }
  if (input.totalBytes > LARK_CLI_MAX_FILE_BYTES) {
    throw new Error(`Attachment "${input.fileName}" exceeds the 20 MiB Feishu / Lark upload limit.`)
  }
  const chunk = Buffer.from(input.contentBase64, 'base64')
  if (chunk.byteLength === 0) {
    throw new Error('Upload chunk cannot be empty.')
  }
  if (chunk.byteLength > LARK_CLI_MAX_CHUNK_BYTES) {
    throw new Error(`Upload chunk exceeds the ${LARK_CLI_MAX_CHUNK_BYTES}-byte chunk limit.`)
  }

  let entry = stagedUploads.get(input.uploadId)
  if (!entry) {
    if (input.offset !== 0) {
      throw new Error('Upload session was not found or expired.')
    }
    if (stagedUploads.size >= MAX_CONCURRENT_UPLOADS) {
      throw new Error('Too many Feishu / Lark file uploads are in progress; try again shortly.')
    }
    entry = {
      ownerKey: input.ownerKey,
      fileName: input.fileName,
      totalBytes: input.totalBytes,
      receivedBytes: 0,
      chunks: [],
      updatedAt: now
    }
    stagedUploads.set(input.uploadId, entry)
  } else {
    if (entry.ownerKey !== input.ownerKey) {
      throw new Error('Upload session was not found or expired.')
    }
    if (entry.fileName !== input.fileName || entry.totalBytes !== input.totalBytes) {
      throw new Error('Upload chunk metadata does not match the staged upload.')
    }
    if (input.offset !== entry.receivedBytes) {
      throw new Error('Upload chunk offset is out of order.')
    }
  }

  if (entry.receivedBytes + chunk.byteLength > entry.totalBytes) {
    removeUpload(input.uploadId)
    throw new Error('Upload chunk exceeded declared attachment size.')
  }
  if (totalStagedBytes + chunk.byteLength > MAX_TOTAL_STAGED_BYTES) {
    if (entry.receivedBytes === 0) {
      stagedUploads.delete(input.uploadId)
    }
    throw new Error('Host Feishu / Lark upload buffer is full; try again shortly.')
  }

  entry.chunks.push(chunk)
  entry.receivedBytes += chunk.byteLength
  entry.updatedAt = now
  totalStagedBytes += chunk.byteLength

  return {
    uploadId: input.uploadId,
    receivedBytes: entry.receivedBytes,
    complete: entry.receivedBytes === entry.totalBytes
  }
}

/** Reads a completed staged upload owned by `ownerKey`; removes it only when `consume` is true. */
export function readStagedLarkOutboundUpload(input: {
  ownerKey: string
  uploadId: string
  fileName: string
  consume?: boolean
  now?: number
}): { fileName: string; bytes: Buffer } {
  const now = input.now ?? Date.now()
  pruneExpired(now)
  const entry = stagedUploads.get(input.uploadId)
  if (!entry || entry.ownerKey !== input.ownerKey || entry.fileName !== input.fileName) {
    throw new Error(`Staged attachment "${input.fileName}" was not found or expired.`)
  }
  if (entry.receivedBytes !== entry.totalBytes) {
    throw new Error(`Staged attachment "${input.fileName}" is incomplete.`)
  }
  const bytes = Buffer.concat(entry.chunks, entry.totalBytes)
  if (input.consume !== false) {
    removeUpload(input.uploadId)
  }
  return { fileName: entry.fileName, bytes }
}

export function releaseStagedLarkOutboundUploads(
  ownerKey: string,
  uploadIds: readonly string[]
): void {
  for (const uploadId of uploadIds) {
    const entry = stagedUploads.get(uploadId)
    if (entry && entry.ownerKey === ownerKey) {
      removeUpload(uploadId)
    }
  }
}

export function clearStagedLarkOutboundUploadsForTests(): void {
  stagedUploads.clear()
  totalStagedBytes = 0
}
