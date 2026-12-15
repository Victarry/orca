// Local zero-cloud host RPC method registry for `orca lark` CLI and `orca bot reply --file`.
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
import { defineMethod, type RpcContext } from '../runtime/rpc/core'
import { resolveBotAllowedFileRoots, resolveLarkCliCaller } from './lark-cli-caller'
import { listLarkCliChats, readLarkCliMessages } from './lark-cli-queries'
import { toLarkCliAppStatus } from './lark-cli-rpc-payload'
import {
  handleLarkCliReply,
  handleLarkCliSend,
  handleLarkCliUploadChunk
} from './lark-cli-rpc-send'
import type { LarkHostService } from './lark-host-service'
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
        const allApps = (await host.listAppStates(caller.bot.id)).map(toLarkCliAppStatus)
        const apps =
          readScope && readScope.kind !== 'none'
            ? allApps
                .filter((app) => app.appId === readScope.appId)
                .map(({ ownerOpenId: _owner, autoReplyChatIds, ...rest }) => ({
                  ...rest,
                  autoReplyChatIds:
                    readScope.kind === 'chat'
                      ? autoReplyChatIds.filter((id) => id === readScope.chatId)
                      : []
                }))
            : readScope?.kind === 'none'
              ? []
              : allApps
        const allowedFileRoots =
          caller.kind === 'bot-session'
            ? resolveBotAllowedFileRoots(
                ctx.runtime,
                caller.bot,
                caller.callerSessionId,
                caller.botSessionId
              )
            : undefined
        return ok({
          bot: { id: caller.bot.id, name: caller.bot.name },
          apps,
          ...(allowedFileRoots ? { allowedFileRoots } : {})
        })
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
      withCliHost(ctx, (host) => handleLarkCliSend(host, ctx, params))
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
      withCliHost(ctx, () => handleLarkCliReply(ctx, params))
  }),
  defineMethod({
    name: 'bots.lark.cliUploadChunk',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLarkCliUploadChunk,
    handler: (params, ctx): Promise<ConnectorLarkResult<LarkCliUploadChunkResult>> =>
      withCliHost(ctx, (host) => handleLarkCliUploadChunk(host, ctx, params))
  })
]
