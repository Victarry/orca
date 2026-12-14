// Bounded, per-owner-isolated, actively-swept in-memory chunk staging store for Lark CLI attachments.
import {
  LARK_CLI_MAX_CHUNK_BYTES,
  LARK_CLI_MAX_CHUNKS_PER_UPLOAD,
  LARK_CLI_MAX_FILE_BYTES
} from '../../shared/rpc-contract/bots-lark-cli-params'

export const LARK_UPLOAD_MAX_CONCURRENT_GLOBAL = 16
export const LARK_UPLOAD_MAX_CONCURRENT_PER_OWNER = 4
export const LARK_UPLOAD_MAX_BYTES_GLOBAL = 64 * 1024 * 1024
export const LARK_UPLOAD_MAX_BYTES_PER_OWNER = 24 * 1024 * 1024
export const LARK_UPLOAD_IDLE_TTL_MS = 5 * 60 * 1_000
export const LARK_UPLOAD_SWEEP_INTERVAL_MS = 60 * 1_000

const UPLOAD_ENTRY_OVERHEAD_BYTES = 2 * 1024
const CHUNK_OVERHEAD_BYTES = 1024

type StagedUpload = {
  ownerKey: string
  fileName: string
  totalBytes: number
  receivedBytes: number
  accountedBytes: number
  chunks: Buffer[]
  updatedAt: number
}

const stagedUploads = new Map<string, StagedUpload>()
let totalAccountedBytes = 0
let sweepTimer: ReturnType<typeof setTimeout> | null = null

function stopSweepTimer(): void {
  if (sweepTimer !== null) {
    clearTimeout(sweepTimer)
    sweepTimer = null
  }
}

/** Arms a single unref'd deadline timer for the earliest staged upload's expiry; stops completely when idle. */
function scheduleNextExpirySweep(now: number = Date.now()): void {
  stopSweepTimer()
  if (stagedUploads.size === 0) {
    return
  }
  let earliestExpiryAt = Infinity
  for (const entry of stagedUploads.values()) {
    const expiresAt = entry.updatedAt + LARK_UPLOAD_IDLE_TTL_MS + 1
    if (expiresAt < earliestExpiryAt) {
      earliestExpiryAt = expiresAt
    }
  }
  const delayMs = Math.max(0, earliestExpiryAt - now)
  sweepTimer = setTimeout(() => {
    sweepTimer = null
    pruneExpired(Date.now())
  }, delayMs)
  sweepTimer.unref?.()
}

function ensureSweepTimer(now: number = Date.now()): void {
  if (sweepTimer === null && stagedUploads.size > 0) {
    scheduleNextExpirySweep(now)
  }
}

function removeUpload(uploadId: string): void {
  const existing = stagedUploads.get(uploadId)
  if (!existing) {
    return
  }
  totalAccountedBytes = Math.max(0, totalAccountedBytes - existing.accountedBytes)
  stagedUploads.delete(uploadId)
  if (stagedUploads.size === 0) {
    stopSweepTimer()
  }
}

function pruneExpired(now: number): void {
  const cutoff = now - LARK_UPLOAD_IDLE_TTL_MS
  let removed = false
  for (const [id, entry] of stagedUploads) {
    if (entry.updatedAt < cutoff) {
      removeUpload(id)
      removed = true
    }
  }
  if (stagedUploads.size > 0 && (removed || sweepTimer === null)) {
    scheduleNextExpirySweep(now)
  }
}

function ownerUsage(ownerKey: string): { slots: number; accountedBytes: number } {
  let slots = 0
  let accountedBytes = 0
  for (const entry of stagedUploads.values()) {
    if (entry.ownerKey === ownerKey) {
      slots += 1
      accountedBytes += entry.accountedBytes
    }
  }
  return { slots, accountedBytes }
}

/** Detaches small chunks from Node's shared 8 KiB Buffer slab so 1-byte chunks cannot pin whole slabs. */
function detachChunkBuffer(raw: Buffer): Buffer {
  if (raw.buffer.byteLength <= raw.byteLength) {
    return raw
  }
  const copy = Buffer.allocUnsafe(raw.byteLength)
  raw.copy(copy)
  return copy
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
  const decoded = Buffer.from(input.contentBase64, 'base64')
  if (decoded.byteLength === 0) {
    throw new Error('Upload chunk cannot be empty.')
  }
  if (decoded.byteLength > LARK_CLI_MAX_CHUNK_BYTES) {
    throw new Error(`Upload chunk exceeds the ${LARK_CLI_MAX_CHUNK_BYTES}-byte chunk limit.`)
  }
  const chunk = detachChunkBuffer(decoded)
  const chunkCost = chunk.byteLength + CHUNK_OVERHEAD_BYTES

  let entry = stagedUploads.get(input.uploadId)
  const isNew = !entry
  const usage = ownerUsage(input.ownerKey)
  if (!entry) {
    if (input.offset !== 0) {
      throw new Error('Upload session was not found or expired.')
    }
    if (usage.slots >= LARK_UPLOAD_MAX_CONCURRENT_PER_OWNER) {
      throw new Error(
        `Too many concurrent Feishu / Lark uploads for this caller (max ${LARK_UPLOAD_MAX_CONCURRENT_PER_OWNER}); finish or retry shortly.`
      )
    }
    if (stagedUploads.size >= LARK_UPLOAD_MAX_CONCURRENT_GLOBAL) {
      throw new Error('Too many Feishu / Lark file uploads are in progress; try again shortly.')
    }
    entry = {
      ownerKey: input.ownerKey,
      fileName: input.fileName,
      totalBytes: input.totalBytes,
      receivedBytes: 0,
      accountedBytes: 0,
      chunks: [],
      updatedAt: now
    }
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
    if (entry.chunks.length >= LARK_CLI_MAX_CHUNKS_PER_UPLOAD) {
      removeUpload(input.uploadId)
      throw new Error(
        `Upload exceeded the maximum of ${LARK_CLI_MAX_CHUNKS_PER_UPLOAD} chunks per attachment.`
      )
    }
  }

  if (entry.receivedBytes + chunk.byteLength > entry.totalBytes) {
    removeUpload(input.uploadId)
    throw new Error('Upload chunk exceeded declared attachment size.')
  }
  const addedCost = chunkCost + (isNew ? UPLOAD_ENTRY_OVERHEAD_BYTES : 0)
  if (usage.accountedBytes + addedCost > LARK_UPLOAD_MAX_BYTES_PER_OWNER) {
    throw new Error('Caller Feishu / Lark upload buffer quota exceeded; finish active sends first.')
  }
  if (totalAccountedBytes + addedCost > LARK_UPLOAD_MAX_BYTES_GLOBAL) {
    throw new Error('Host Feishu / Lark upload buffer is full; try again shortly.')
  }

  if (isNew) {
    stagedUploads.set(input.uploadId, entry)
    ensureSweepTimer(now)
  }
  entry.chunks.push(chunk)
  entry.receivedBytes += chunk.byteLength
  entry.accountedBytes += addedCost
  entry.updatedAt = now
  totalAccountedBytes += addedCost

  return {
    uploadId: input.uploadId,
    receivedBytes: entry.receivedBytes,
    complete: entry.receivedBytes === entry.totalBytes
  }
}

/** Validates ownership and completeness of a staged upload WITHOUT allocating/concatenating bytes. */
export function inspectStagedLarkOutboundUpload(input: {
  ownerKey: string
  uploadId: string
  fileName: string
  now?: number
}): { fileName: string; totalBytes: number } {
  const now = input.now ?? Date.now()
  pruneExpired(now)
  const entry = stagedUploads.get(input.uploadId)
  if (!entry || entry.ownerKey !== input.ownerKey || entry.fileName !== input.fileName) {
    throw new Error(`Staged attachment "${input.fileName}" was not found or expired.`)
  }
  if (entry.receivedBytes !== entry.totalBytes) {
    throw new Error(`Staged attachment "${input.fileName}" is incomplete.`)
  }
  return { fileName: entry.fileName, totalBytes: entry.totalBytes }
}

/** Materializes a completed staged upload owned by `ownerKey`; removes it only when `consume` is true. */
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
  const bytes =
    entry.chunks.length === 1 ? entry.chunks[0]! : Buffer.concat(entry.chunks, entry.totalBytes)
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

/** Clears all staged uploads and stops the active sweep timer (called on host shutdown/pause). */
export function clearAllStagedLarkOutboundUploads(): void {
  stagedUploads.clear()
  totalAccountedBytes = 0
  stopSweepTimer()
}

export function clearStagedLarkOutboundUploadsForTests(): void {
  clearAllStagedLarkOutboundUploads()
}

export function getStagedLarkUploadStatsForTests(): {
  count: number
  totalAccountedBytes: number
  hasActiveSweepTimer: boolean
} {
  return {
    count: stagedUploads.size,
    totalAccountedBytes,
    hasActiveSweepTimer: sweepTimer !== null
  }
}
