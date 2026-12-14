// Send, reply, and chunk-upload RPC handlers for local Feishu/Lark CLI.
import type { ConnectorLarkResult } from '../../shared/connector-bot-lark-contract'
import type {
  LarkCliFileInputValue,
  LarkCliReplyResult,
  LarkCliSendResult,
  LarkCliUploadChunkResult
} from '../../shared/rpc-contract/bots-lark-cli-params'
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../bots/bot-look-around-policy'
import type { RpcContext } from '../runtime/rpc/core'
import { replyToLarkTurn, resolveFrozenLarkReplyContext } from './lark-bot-reply'
import {
  callerUploadOwnerKey,
  resolveLarkCliCaller,
  verifyMatchedSessionCaller
} from './lark-cli-caller'
import {
  materializeTransferredFiles,
  validateTransferredFilesMetadata
} from './lark-cli-rpc-payload'
import type { LarkHostService } from './lark-host-service'
import {
  releaseStagedLarkOutboundUploads,
  stageLarkOutboundUploadChunk
} from './lark-outbound-upload-store'
import { deliverLarkProactive } from './lark-proactive-delivery'

const ok = <T>(value: T): ConnectorLarkResult<T> => ({ ok: true, value })
const fail = <T>(error: string, retryId?: string): ConnectorLarkResult<T> =>
  retryId ? { ok: false, error, retryId } : { ok: false, error }

export async function handleLarkCliSend(
  host: LarkHostService,
  ctx: RpcContext,
  params: {
    callerSessionId?: string
    bot?: string
    appId?: string
    target: string
    text?: string
    files?: LarkCliFileInputValue[]
    filePaths?: string[]
    mode?: 'card' | 'plain'
    replyTo?: string
    title?: string
    replyId?: string
  }
): Promise<ConnectorLarkResult<LarkCliSendResult>> {
  const caller = await resolveLarkCliCaller(ctx, host, params)
  if (caller.kind === 'bot-session' && params.filePaths?.length) {
    return fail(
      'Bot and worker sessions cannot pass raw host filePaths; upload file bytes via the CLI or pass an authorized sessionAttachmentId.'
    )
  }
  const ownerKey = callerUploadOwnerKey(ctx, caller)
  const { uploadIds } = validateTransferredFilesMetadata(params.files, ownerKey)
  const sessionIds =
    caller.kind === 'bot-session'
      ? [...new Set([caller.callerSessionId, caller.botSessionId])]
      : undefined
  let materialized = false
  try {
    const sent = await deliverLarkProactive({
      runtime: ctx.runtime,
      host,
      bot: caller.bot,
      target: params.target,
      appId: params.appId,
      text: params.text,
      loadFiles: params.files?.length
        ? async () => {
            materialized = true
            return (await materializeTransferredFiles(params.files, ownerKey, { sessionIds })).files
          }
        : undefined,
      filePaths: caller.kind === 'owner' ? params.filePaths : undefined,
      mode: params.mode,
      replyTo: params.replyTo,
      title: params.title,
      replyId: params.replyId,
      callerSessionId: caller.kind === 'bot-session' ? caller.botSessionId : undefined,
      workerDispatch: caller.kind === 'bot-session' ? caller.workerDispatch : undefined,
      enforceWhitelist: caller.kind === 'bot-session'
    })
    releaseStagedLarkOutboundUploads(ownerKey, uploadIds)
    return ok(sent)
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Feishu / Lark send failed.'
    if (params.replyId && (materialized || !params.files?.length)) {
      return fail(`${msg} (retry with --retry-id ${params.replyId})`, params.replyId)
    }
    return fail(msg)
  }
}

export async function handleLarkCliReply(
  ctx: RpcContext,
  params: {
    callerSessionId: string
    replyTicket: string
    replyId: string
    text?: string
    files?: LarkCliFileInputValue[]
    filePaths?: string[]
  }
): Promise<ConnectorLarkResult<LarkCliReplyResult>> {
  if (params.filePaths?.length) {
    return fail(
      'Bot sessions cannot pass raw host filePaths to cliReply; upload file bytes via the CLI or pass an authorized sessionAttachmentId.'
    )
  }
  const verifiedSessionId = verifyMatchedSessionCaller(ctx, params.callerSessionId)
  if (!verifiedSessionId) {
    return fail(
      'Cannot send Feishu / Lark turn reply: caller session evidence is missing or does not match.'
    )
  }
  if (ctx.runtime.lookAround?.botOfTidyUp(verifiedSessionId)) {
    return fail(REPLY_ONLY_REFUSAL)
  }
  if (ctx.runtime.lookAround?.botOfLook(verifiedSessionId)) {
    return fail(LOOK_AROUND_REFUSAL)
  }
  const larkContext = resolveFrozenLarkReplyContext(ctx.runtime, {
    ticketId: params.replyTicket,
    verifiedSessionId,
    replyId: params.replyId
  })
  const ownerKey = `session:${verifiedSessionId}`
  const { uploadIds } = validateTransferredFilesMetadata(params.files, ownerKey)
  const { files } = await materializeTransferredFiles(params.files, ownerKey, {
    sessionIds: [verifiedSessionId]
  })
  const replied = await replyToLarkTurn(ctx.runtime, larkContext, {
    replyId: params.replyId,
    text: params.text,
    files,
    sessionId: verifiedSessionId,
    ticketId: params.replyTicket
  })
  releaseStagedLarkOutboundUploads(ownerKey, uploadIds)
  return ok(replied)
}

export async function handleLarkCliUploadChunk(
  host: LarkHostService,
  ctx: RpcContext,
  params: {
    callerSessionId?: string
    bot?: string
    uploadId: string
    fileName: string
    totalBytes: number
    offset: number
    contentBase64: string
  }
): Promise<ConnectorLarkResult<LarkCliUploadChunkResult>> {
  const caller = await resolveLarkCliCaller(ctx, host, params)
  if (caller.kind === 'bot-session') {
    if (ctx.runtime.lookAround?.botOfTidyUp(caller.botSessionId)) {
      return fail(REPLY_ONLY_REFUSAL)
    }
    if (ctx.runtime.lookAround?.botOfLook(caller.botSessionId)) {
      return fail(LOOK_AROUND_REFUSAL)
    }
  }
  const ownerKey = callerUploadOwnerKey(ctx, caller)
  return ok(
    stageLarkOutboundUploadChunk({
      ownerKey,
      uploadId: params.uploadId,
      fileName: params.fileName,
      totalBytes: params.totalBytes,
      offset: params.offset,
      contentBase64: params.contentBase64
    })
  )
}
