// Safe status projection and deferred, deduplicated, session-scoped attachment materialization for Lark CLI RPCs.
import { join } from 'node:path'
import { sanitizeAgentSessionAttachmentName } from '../../shared/agent-session/agent-session-attachments'
import { readLarkFileWithinAnchoredRoots } from '../../shared/lark/lark-safe-file-read'
import {
  LARK_CLI_MAX_FILE_BYTES,
  LARK_CLI_MAX_TOTAL_SEND_BYTES,
  type LarkCliAppStatus,
  type LarkCliFileInputValue
} from '../../shared/rpc-contract/bots-lark-cli-params'
import { sameSession } from '../bots/bot-turn-for'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { LarkAppRuntimeState } from './lark-host-service'
import type { LarkOutboundFileBytes } from './lark-outbound-files'
import {
  inspectStagedLarkOutboundUpload,
  readStagedLarkOutboundUpload
} from './lark-outbound-upload-store'

const SAFE_ATTACHMENT_ID = /^[A-Za-z0-9_-]{1,128}$/

/** Explicit safe field allowlist for `bots.lark.cliStatus` — never exposes `pairingCode`. */
export function toLarkCliAppStatus(state: LarkAppRuntimeState): LarkCliAppStatus {
  const connectedAt =
    state.wsState === 'connected'
      ? state.wsHistory.toReversed().find((entry) => entry.state === 'connected')?.at
      : undefined
  return {
    appId: state.appId,
    region: state.region,
    wsState: state.wsState,
    ...(state.ownerOpenId ? { ownerOpenId: state.ownerOpenId } : {}),
    ...(state.ownerName ? { ownerName: state.ownerName } : {}),
    ...(state.botOpenId ? { botOpenId: state.botOpenId } : {}),
    ...(state.tenantName ? { tenantName: state.tenantName } : {}),
    ...(state.groupMsgStatus ? { groupMsgStatus: state.groupMsgStatus } : {}),
    autoReplyChatIds: [...(state.autoReplyChatIds ?? [])],
    ...(connectedAt !== undefined ? { connectedAt } : {}),
    pendingPairing: !state.ownerOpenId
  }
}

function estimateBase64Bytes(encoded: string): number {
  const trimmed = encoded.trim()
  const padding = trimmed.endsWith('==') ? 2 : trimmed.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding)
}

/**
 * Validates transferred file descriptors BEFORE authorization without concatenating staged chunks:
 * rejects duplicate uploadIds and enforces the 20 MiB combined per-send attachment budget.
 */
export function validateTransferredFilesMetadata(
  inputs: readonly LarkCliFileInputValue[] | undefined,
  ownerKey: string
): { uploadIds: string[] } {
  if (!inputs || inputs.length === 0) {
    return { uploadIds: [] }
  }
  const seenUploadIds = new Set<string>()
  const uploadIds: string[] = []
  let estimatedTotalBytes = 0
  for (const item of inputs) {
    if ('contentBase64' in item) {
      estimatedTotalBytes += estimateBase64Bytes(item.contentBase64)
    } else if ('uploadId' in item) {
      if (seenUploadIds.has(item.uploadId)) {
        throw new Error(
          `Duplicate uploadId "${item.uploadId}" in a single Feishu / Lark send request is not allowed.`
        )
      }
      seenUploadIds.add(item.uploadId)
      uploadIds.push(item.uploadId)
      const info = inspectStagedLarkOutboundUpload({
        ownerKey,
        uploadId: item.uploadId,
        fileName: item.fileName
      })
      estimatedTotalBytes += info.totalBytes
    }
    if (estimatedTotalBytes > LARK_CLI_MAX_TOTAL_SEND_BYTES) {
      throw new Error('Combined Feishu / Lark attachments exceed the 20 MiB per-send limit.')
    }
  }
  return { uploadIds }
}

async function readVerifiedSessionAttachment(
  attachmentId: string,
  fileName: string,
  sessionIds: readonly string[] | undefined
): Promise<LarkOutboundFileBytes> {
  if (!sessionIds || sessionIds.length === 0) {
    throw new Error('Session attachment references require a verified agent session.')
  }
  if (!SAFE_ATTACHMENT_ID.test(attachmentId)) {
    throw new Error(`Invalid session attachment reference "${attachmentId}".`)
  }
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    throw new Error('Session attachment store is unavailable on this host.')
  }
  const sanitizedName = sanitizeAgentSessionAttachmentName(fileName)
  const candidatePath = join(store.rootDir, attachmentId, sanitizedName)
  await store.whenWritten(candidatePath)
  const claimedBy = await store.claimingSessions(candidatePath)
  const owned = claimedBy.some((claimed) =>
    sessionIds.some((sessionId) => sameSession(claimed, sessionId))
  )
  if (!owned) {
    throw new Error(
      `Refused: session attachment "${attachmentId}" does not belong to this agent session.`
    )
  }
  return readLarkFileWithinAnchoredRoots({
    rawPath: fileName,
    resolvedPath: candidatePath,
    anchoredRoots: [join(store.rootDir, attachmentId)],
    requireAnchored: true,
    rejectSensitive: false,
    maxBytes: LARK_CLI_MAX_FILE_BYTES
  })
}

/**
 * Materializes inline, chunk-staged, and session-owned attachments AFTER authorization passes.
 * Rejects duplicate `uploadId` entries and enforces the 20 MiB total attachment cap.
 */
export async function materializeTransferredFiles(
  inputs: readonly LarkCliFileInputValue[] | undefined,
  ownerKey: string,
  options: { sessionIds?: readonly string[] } = {}
): Promise<{ files: LarkOutboundFileBytes[]; uploadIds: string[] }> {
  if (!inputs || inputs.length === 0) {
    return { files: [], uploadIds: [] }
  }
  const seenUploadIds = new Set<string>()
  const uploadIds: string[] = []
  const files: LarkOutboundFileBytes[] = []
  let totalBytes = 0

  for (const item of inputs) {
    let loaded: LarkOutboundFileBytes
    if ('contentBase64' in item) {
      loaded = { fileName: item.fileName, bytes: Buffer.from(item.contentBase64, 'base64') }
    } else if ('uploadId' in item) {
      if (seenUploadIds.has(item.uploadId)) {
        throw new Error(
          `Duplicate uploadId "${item.uploadId}" in a single Feishu / Lark send request is not allowed.`
        )
      }
      seenUploadIds.add(item.uploadId)
      uploadIds.push(item.uploadId)
      loaded = readStagedLarkOutboundUpload({
        ownerKey,
        uploadId: item.uploadId,
        fileName: item.fileName,
        consume: false
      })
    } else {
      loaded = await readVerifiedSessionAttachment(
        item.sessionAttachmentId,
        item.fileName,
        options.sessionIds
      )
    }
    totalBytes += loaded.bytes.byteLength
    if (totalBytes > LARK_CLI_MAX_TOTAL_SEND_BYTES) {
      throw new Error('Combined Feishu / Lark attachments exceed the 20 MiB per-send limit.')
    }
    files.push(loaded)
  }
  return { files, uploadIds }
}
