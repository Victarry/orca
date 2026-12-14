// Local zero-cloud host RPC handlers for `orca lark` CLI and `orca bot reply --file`.
import { BOT_LARK_OFF, type ConnectorLarkResult } from '../../shared/connector-bot-lark-contract'
import {
  BotLarkCliChats,
  BotLarkCliReact,
  BotLarkCliRead,
  BotLarkCliReply,
  BotLarkCliSend,
  BotLarkCliStatus,
  BotLarkCliUploadChunk,
  type LarkCliChatsResult,
  type LarkCliReactResult,
  type LarkCliReadResult,
  type LarkCliReplyResult,
  type LarkCliSendResult,
  type LarkCliStatusResult,
  type LarkCliUploadChunkResult
} from '../../shared/rpc-contract/bots-lark-cli-params'
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../bots/bot-look-around-policy'
import { defineMethod, type RpcContext } from '../runtime/rpc/core'
import { replyToLarkTurn, resolveFrozenLarkReplyContext } from './lark-bot-reply'
import {
  callerUploadOwnerKey,
  resolveBotAllowedFileRoots,
  resolveLarkCliCaller,
  verifyMatchedSessionCaller
} from './lark-cli-caller'
import { listLarkCliChats, readLarkCliMessages } from './lark-cli-queries'
import { resolveTransferredFiles, toLarkCliAppStatus } from './lark-cli-rpc-payload'
import type { LarkHostService } from './lark-host-service'
import {
  releaseStagedLarkOutboundUploads,
  stageLarkOutboundUploadChunk
} from './lark-outbound-upload-store'
import { deliverLarkProactive } from './lark-proactive-delivery'
import {
  assertLarkSessionActionAllowed,
  larkReadScopeOfGuard,
  resolveAndGuardLarkMessageDestination
} from './lark-proactive-guard'
import { normalizeLarkEmoji, resolveLarkAppAndClient } from './lark-proactive-target'
import { larkConnectorOn } from './lark-switch'

export { toLarkCliAppStatus } from './lark-cli-rpc-payload'

const ok = <T>(value: T): ConnectorLarkResult<T> => ({ ok: true, value })
const fail = <T>(error: string): ConnectorLarkResult<T> => ({ ok: false, error })

async function withCliHost<T>(
  context: RpcContext,
  run: (host: LarkHostService) => Promise<ConnectorLarkResult<T>>
): Promise<ConnectorLarkResult<T>> {
  if (!larkConnectorOn()) {
    return fail(BOT_LARK_OFF)
  }
  const ensured = await context.runtime.ensureLarkHost?.().catch(() => null)
  const host = ensured ?? context.runtime.larkHost
  if (!larkConnectorOn() || !host) {
    return fail(BOT_LARK_OFF)
  }
  try {
    return await run(host)
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'Feishu / Lark request failed.')
  }
}

export const LARK_CLI_RPC_METHODS = [
  defineMethod({
    name: 'bots.lark.cliStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLarkCliStatus,
    handler: (params, ctx): Promise<ConnectorLarkResult<LarkCliStatusResult>> =>
      withCliHost(ctx, async (host) => {
        const caller = await resolveLarkCliCaller(ctx, host, params)
        const apps = (await host.listAppStates(caller.bot.id)).map(toLarkCliAppStatus)
        return ok({ bot: { id: caller.bot.id, name: caller.bot.name }, apps })
      })
  }),
  defineMethod({
    name: 'bots.lark.cliChats',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLarkCliChats,
    handler: (params, ctx): Promise<ConnectorLarkResult<LarkCliChatsResult>> =>
      withCliHost(ctx, async (host) => {
        const caller = await resolveLarkCliCaller(ctx, host, params)
        const readScope =
          caller.kind === 'bot-session'
            ? larkReadScopeOfGuard(
                await assertLarkSessionActionAllowed({
                  runtime: ctx.runtime,
                  callerSessionId: caller.botSessionId,
                  verb: 'read',
                  workerDispatch: caller.workerDispatch,
                  stateStore: host.stateStore
                })
              )
            : undefined
        return ok(
          await listLarkCliChats({
            host,
            bot: caller.bot,
            appId: params.appId,
            search: params.search,
            readScope
          })
        )
      })
  }),
  defineMethod({
    name: 'bots.lark.cliRead',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLarkCliRead,
    handler: (params, ctx): Promise<ConnectorLarkResult<LarkCliReadResult>> =>
      withCliHost(ctx, async (host) => {
        const caller = await resolveLarkCliCaller(ctx, host, params)
        const readScope =
          caller.kind === 'bot-session'
            ? larkReadScopeOfGuard(
                await assertLarkSessionActionAllowed({
                  runtime: ctx.runtime,
                  callerSessionId: caller.botSessionId,
                  verb: 'read',
                  workerDispatch: caller.workerDispatch,
                  stateStore: host.stateStore
                })
              )
            : undefined
        return ok(
          await readLarkCliMessages({
            host,
            bot: caller.bot,
            target: params.target,
            appId: params.appId,
            limit: params.limit,
            readScope
          })
        )
      })
  }),
  defineMethod({
    name: 'bots.lark.cliSend',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLarkCliSend,
    handler: (params, ctx): Promise<ConnectorLarkResult<LarkCliSendResult>> =>
      withCliHost(ctx, async (host) => {
        const caller = await resolveLarkCliCaller(ctx, host, params)
        const ownerKey = callerUploadOwnerKey(ctx, caller)
        const { files, uploadIds } = resolveTransferredFiles(params.files, ownerKey)
        const allowedFileRoots =
          caller.kind === 'bot-session' && params.filePaths?.length
            ? resolveBotAllowedFileRoots(
                ctx.runtime,
                caller.bot,
                caller.callerSessionId,
                caller.botSessionId
              )
            : undefined
        const sent = await deliverLarkProactive({
          runtime: ctx.runtime,
          host,
          bot: caller.bot,
          target: params.target,
          appId: params.appId,
          text: params.text,
          files,
          filePaths: params.filePaths,
          allowedFileRoots,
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
      })
  }),
  defineMethod({
    name: 'bots.lark.cliReact',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLarkCliReact,
    handler: (params, ctx): Promise<ConnectorLarkResult<LarkCliReactResult>> =>
      withCliHost(ctx, async (host) => {
        const caller = await resolveLarkCliCaller(ctx, host, params)
        const sessionContext =
          caller.kind === 'bot-session'
            ? await assertLarkSessionActionAllowed({
                runtime: ctx.runtime,
                callerSessionId: caller.botSessionId,
                verb: 'write',
                workerDispatch: caller.workerDispatch,
                stateStore: host.stateStore
              })
            : undefined
        const { app, client } = await resolveLarkAppAndClient(host, caller.bot, params.appId)
        const destination = await resolveAndGuardLarkMessageDestination({
          bot: caller.bot,
          app,
          client,
          stateStore: host.stateStore,
          messageId: params.messageId,
          enforceWhitelist: caller.kind === 'bot-session',
          sessionContext
        })
        const emojiType = normalizeLarkEmoji(params.emoji)
        const reacted = await client.addReaction(params.messageId, emojiType)
        return ok({
          appId: app.appId,
          ...('chatId' in destination ? { chatId: destination.chatId } : {}),
          messageId: params.messageId,
          emojiType,
          reactionId: reacted.reactionId
        })
      })
  }),
  defineMethod({
    name: 'bots.lark.cliReply',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLarkCliReply,
    handler: (params, ctx): Promise<ConnectorLarkResult<LarkCliReplyResult>> =>
      withCliHost(ctx, async () => {
        const verifiedSessionId = verifyMatchedSessionCaller(ctx, params.callerSessionId)
        if (!verifiedSessionId) {
          return fail(
            'Cannot send Feishu / Lark turn reply: caller session evidence is missing or does not match.'
          )
        }
        const larkContext = resolveFrozenLarkReplyContext(ctx.runtime, {
          ticketId: params.replyTicket,
          verifiedSessionId,
          replyId: params.replyId
        })
        const ownerKey = `session:${verifiedSessionId}`
        const { files, uploadIds } = resolveTransferredFiles(params.files, ownerKey)
        const bot = ctx.runtime.bots.list().find((entry) => entry.id === larkContext.botId)
        const allowedFileRoots =
          bot && params.filePaths?.length
            ? resolveBotAllowedFileRoots(ctx.runtime, bot, verifiedSessionId, verifiedSessionId)
            : undefined
        const replied = await replyToLarkTurn(ctx.runtime, larkContext, {
          replyId: params.replyId,
          text: params.text,
          files,
          filePaths: params.filePaths,
          allowedFileRoots,
          sessionId: verifiedSessionId,
          ticketId: params.replyTicket
        })
        releaseStagedLarkOutboundUploads(ownerKey, uploadIds)
        return ok(replied)
      })
  }),
  defineMethod({
    name: 'bots.lark.cliUploadChunk',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLarkCliUploadChunk,
    handler: (params, ctx): Promise<ConnectorLarkResult<LarkCliUploadChunkResult>> =>
      withCliHost(ctx, async (host) => {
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
      })
  })
]
