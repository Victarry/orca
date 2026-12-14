// Local zero-cloud host RPC handlers for `orca lark` CLI and `orca bot reply --file`.
import { chatPaneKey } from '../../shared/agent-session/view/structured-agent-session-projection'
import { botOfAddress } from '../../shared/bot-roster'
import { botLarkApps, type Bot } from '../../shared/bot-types'
import { BOT_LARK_OFF, type ConnectorLarkResult } from '../../shared/connector-bot-lark-contract'
import {
  BotLarkCliChats,
  BotLarkCliReact,
  BotLarkCliRead,
  BotLarkCliReply,
  BotLarkCliSend,
  BotLarkCliStatus,
  type LarkCliChatsResult,
  type LarkCliReactResult,
  type LarkCliReadResult,
  type LarkCliReplyResult,
  type LarkCliSendResult,
  type LarkCliStatusResult
} from '../../shared/rpc-contract/bots-lark-cli-params'
import { botOfSession } from '../bots/bot-session-tabs'
import { defineMethod, type RpcContext } from '../runtime/rpc/core'
import { replyToLarkTurn, resolveActiveLarkReplyContext } from './lark-bot-reply'
import { listLarkCliChats, readLarkCliMessages } from './lark-cli-queries'
import type { LarkHostService } from './lark-host-service'
import { deliverLarkProactive } from './lark-proactive-delivery'
import { assertLarkSessionActionAllowed } from './lark-proactive-guard'
import { normalizeLarkEmoji, resolveLarkAppAndClient } from './lark-proactive-target'
import { toLarkAppStatus } from './lark-setup-service'
import { larkConnectorOn } from './lark-switch'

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

async function resolveCliBot(
  context: RpcContext,
  host: LarkHostService,
  input: { callerSessionId?: string; bot?: string }
): Promise<{ bot: Bot; botSessionId?: string }> {
  context.runtime.bots.assertEnabled()
  const bots = context.runtime.bots.list()
  const sessionBot =
    input.callerSessionId && context.pairedDeviceId === undefined
      ? botOfSession(context.runtime.bots, input.callerSessionId)
      : null
  if (sessionBot) {
    if (input.bot) {
      const requested = botOfAddress(bots, input.bot)
      if (!requested || requested.id !== sessionBot.id) {
        throw new Error(
          `Cannot target another bot ("${input.bot}") from bot "${sessionBot.name}"'s session.`
        )
      }
    }
    return { bot: sessionBot, botSessionId: input.callerSessionId }
  }
  if (input.bot) {
    const found = botOfAddress(bots, input.bot)
    if (!found) {
      throw new Error(`Bot not found: "${input.bot}".`)
    }
    return { bot: found }
  }
  const linkedBotIds = new Set((await host.listAppStates()).map((app) => app.botId))
  const candidates = bots.filter(
    (entry) => botLarkApps(entry).length > 0 || linkedBotIds.has(entry.id)
  )
  if (candidates.length === 1) {
    return { bot: candidates[0]! }
  }
  if (candidates.length === 0) {
    throw new Error('No bot on this host has a connected Feishu / Lark app.')
  }
  const names = candidates.map((entry) => entry.name).join(', ')
  throw new Error(`Multiple bots have Feishu / Lark apps (${names}). Pass --bot <name|id>.`)
}

export const LARK_CLI_RPC_METHODS = [
  defineMethod({
    name: 'bots.lark.cliStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLarkCliStatus,
    handler: (params, ctx): Promise<ConnectorLarkResult<LarkCliStatusResult>> =>
      withCliHost(ctx, async (host) => {
        const { bot } = await resolveCliBot(ctx, host, params)
        const apps = (await host.listAppStates(bot.id)).map(toLarkAppStatus)
        return ok({ bot: { id: bot.id, name: bot.name }, apps })
      })
  }),
  defineMethod({
    name: 'bots.lark.cliChats',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLarkCliChats,
    handler: (params, ctx): Promise<ConnectorLarkResult<LarkCliChatsResult>> =>
      withCliHost(ctx, async (host) => {
        const { bot, botSessionId } = await resolveCliBot(ctx, host, params)
        if (botSessionId) {
          await assertLarkSessionActionAllowed({
            runtime: ctx.runtime,
            callerSessionId: botSessionId,
            verb: 'read'
          })
        }
        return ok(await listLarkCliChats({ host, bot, appId: params.appId, search: params.search }))
      })
  }),
  defineMethod({
    name: 'bots.lark.cliRead',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLarkCliRead,
    handler: (params, ctx): Promise<ConnectorLarkResult<LarkCliReadResult>> =>
      withCliHost(ctx, async (host) => {
        const { bot, botSessionId } = await resolveCliBot(ctx, host, params)
        if (botSessionId) {
          await assertLarkSessionActionAllowed({
            runtime: ctx.runtime,
            callerSessionId: botSessionId,
            verb: 'read'
          })
        }
        return ok(
          await readLarkCliMessages({
            host,
            bot,
            target: params.target,
            appId: params.appId,
            limit: params.limit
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
        const { bot, botSessionId } = await resolveCliBot(ctx, host, params)
        return ok(
          await deliverLarkProactive({
            runtime: ctx.runtime,
            host,
            bot,
            target: params.target,
            appId: params.appId,
            text: params.text,
            filePaths: params.filePaths,
            mode: params.mode,
            replyTo: params.replyTo,
            title: params.title,
            replyId: params.replyId,
            callerSessionId: botSessionId
          })
        )
      })
  }),
  defineMethod({
    name: 'bots.lark.cliReact',
    permission: 'workspace',
    share: 'not-shared',
    params: BotLarkCliReact,
    handler: (params, ctx): Promise<ConnectorLarkResult<LarkCliReactResult>> =>
      withCliHost(ctx, async (host) => {
        const { bot, botSessionId } = await resolveCliBot(ctx, host, params)
        if (botSessionId) {
          await assertLarkSessionActionAllowed({
            runtime: ctx.runtime,
            callerSessionId: botSessionId,
            verb: 'write'
          })
        }
        const { app, client } = await resolveLarkAppAndClient(host, bot, params.appId)
        const emojiType = normalizeLarkEmoji(params.emoji)
        const reacted = await client.addReaction(params.messageId, emojiType)
        return ok({
          appId: app.appId,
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
        const target =
          ctx.runtime
            .getExternalConversationSeam()
            ?.replyTarget(chatPaneKey(params.callerSessionId)) ?? null
        const larkContext = await resolveActiveLarkReplyContext(
          ctx.runtime,
          params.callerSessionId,
          target
        )
        if (!larkContext) {
          return fail('not_a_lark_turn')
        }
        return ok(
          await replyToLarkTurn(ctx.runtime, larkContext, {
            replyId: params.replyId,
            text: params.text,
            filePaths: params.filePaths,
            sessionId: params.callerSessionId
          })
        )
      })
  })
]
