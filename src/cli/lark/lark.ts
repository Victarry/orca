// Local zero-cloud `orca lark` CLI handlers talking directly to the host LarkHostService.
import { randomUUID } from 'node:crypto'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { ConnectorLarkResult } from '../../shared/connector-bot-lark-contract'
import {
  LARK_CLI_MAX_FILES_PER_SEND,
  type LarkCliChatsResult,
  type LarkCliReactResult,
  type LarkCliReadResult,
  type LarkCliSendResult,
  type LarkCliStatusResult
} from '../../shared/rpc-contract/bots-lark-cli-params'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getPresentNonBlankRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { readMessageText } from '../slack/slack-action-args'
import { prepareCliLarkFileInputs } from './lark-cli-files'
import {
  formatLarkChats,
  formatLarkReact,
  formatLarkRead,
  formatLarkSend,
  formatLarkStatus
} from './lark-format'

function callerAndBot(flags: HandlerContext['flags']): {
  callerSessionId?: string
  bot?: string
  appId?: string
} {
  const callerSessionId = readInjectedAgentSessionId()
  const bot = getOptionalStringFlag(flags, 'bot')?.trim()
  const appId = getOptionalStringFlag(flags, 'app')?.trim()
  return {
    ...(callerSessionId ? { callerSessionId } : {}),
    ...(bot ? { bot } : {}),
    ...(appId ? { appId } : {})
  }
}

function unwrapLarkResult<T>(
  response: Awaited<ReturnType<HandlerContext['client']['call']>> & {
    result: ConnectorLarkResult<T>
  }
) {
  if (!response.result.ok) {
    throw new RuntimeClientError(
      'lark_command_failed',
      response.result.error,
      response.result.retryId ? { retryId: response.result.retryId } : undefined
    )
  }
  return { ...response, result: response.result.value }
}

export const LARK_HANDLERS: Record<string, CommandHandler> = {
  'lark status': async ({ client, flags, json }) => {
    const { callerSessionId, bot } = callerAndBot(flags)
    const response = await client.call<ConnectorLarkResult<LarkCliStatusResult>>(
      'bots.lark.cliStatus',
      {
        ...(callerSessionId ? { callerSessionId } : {}),
        ...(bot ? { bot } : {})
      }
    )
    printResult(unwrapLarkResult(response), json, formatLarkStatus)
  },
  'lark chats': async ({ client, flags, json }) => {
    const search = getOptionalStringFlag(flags, 'search')?.trim()
    const response = await client.call<ConnectorLarkResult<LarkCliChatsResult>>(
      'bots.lark.cliChats',
      {
        ...callerAndBot(flags),
        ...(search ? { search } : {})
      }
    )
    printResult(unwrapLarkResult(response), json, formatLarkChats)
  },
  'lark read': async ({ client, flags, json }) => {
    const target = getRequiredStringFlag(flags, 'target').trim()
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const response = await client.call<ConnectorLarkResult<LarkCliReadResult>>(
      'bots.lark.cliRead',
      {
        ...callerAndBot(flags),
        target,
        ...(limit !== undefined ? { limit } : {})
      }
    )
    printResult(unwrapLarkResult(response), json, formatLarkRead)
  },
  'lark send': async ({ client, flags, json, cwd }) => {
    const target = getRequiredStringFlag(flags, 'target').trim()
    const useCard = flags.get('card') === true
    const usePlain = flags.get('plain') === true
    if (useCard && usePlain) {
      throw new RuntimeClientError('invalid_argument', 'Pass either --card or --plain, not both.')
    }
    const text = await readMessageText(flags, cwd, false)
    const rawPaths = getPresentNonBlankRepeatedStringFlag(flags, 'file')
    if (rawPaths.length > LARK_CLI_MAX_FILES_PER_SEND) {
      throw new RuntimeClientError(
        'invalid_argument',
        `At most ${LARK_CLI_MAX_FILES_PER_SEND} --file attachments are allowed per send.`
      )
    }
    if (!text && rawPaths.length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --text, --text-file, or at least one --file attachment.'
      )
    }
    const baseCaller = callerAndBot(flags)
    const files = await prepareCliLarkFileInputs({
      client,
      cwd,
      rawPaths,
      callerParams: {
        ...(baseCaller.callerSessionId ? { callerSessionId: baseCaller.callerSessionId } : {}),
        ...(baseCaller.bot ? { bot: baseCaller.bot } : {})
      }
    })
    const replyTo = getOptionalStringFlag(flags, 'reply-to')?.trim()
    const title = getOptionalStringFlag(flags, 'title')?.trim()
    const retryId = getOptionalStringFlag(flags, 'retry-id')?.trim() || randomUUID()
    const response = await client.call<ConnectorLarkResult<LarkCliSendResult>>(
      'bots.lark.cliSend',
      {
        ...baseCaller,
        target,
        ...(text ? { text } : {}),
        ...(files.length > 0 ? { files } : {}),
        mode: usePlain ? 'plain' : 'card',
        ...(replyTo ? { replyTo } : {}),
        ...(title ? { title } : {}),
        replyId: retryId
      }
    )
    printResult(unwrapLarkResult(response), json, formatLarkSend)
  },
  'lark react': async ({ client, flags, json }) => {
    const messageId = getRequiredStringFlag(flags, 'message-id').trim()
    const emoji = getRequiredStringFlag(flags, 'emoji').trim()
    const response = await client.call<ConnectorLarkResult<LarkCliReactResult>>(
      'bots.lark.cliReact',
      {
        ...callerAndBot(flags),
        messageId,
        emoji
      }
    )
    printResult(unwrapLarkResult(response), json, formatLarkReact)
  }
}
