// Local zero-cloud file reply bridge for `orca bot reply --file` on Feishu/Lark-woken turns.
import type { ConnectorLarkResult } from '../../shared/connector-bot-lark-contract'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { HandlerContext } from '../dispatch/dispatch'
import { prepareCliLarkFileInputs } from '../lark/lark-cli-files'
import { RuntimeClientError } from '../runtime/connection/types'
import type { LocalFile } from '../slack/slack-action-files'
import type { ActionResult } from '../slack/slack-action-format'

export const LARK_LOCAL_REPLY_REQUIRED = 'lark_local_reply_required'

type LarkCliReplyValue = {
  status: 'posted'
  place: string
  messageIds: string[]
  posts: number
}

function extractLarkReplyTicket(
  data: unknown
): { replyTicket: string; replyId: string; allowedFileRoots?: string[] } | null {
  if (typeof data !== 'object' || data === null) {
    return null
  }
  const ticket = 'larkReplyTicket' in data ? data.larkReplyTicket : undefined
  const replyId = 'replyId' in data ? data.replyId : undefined
  const rawRoots = 'allowedFileRoots' in data ? data.allowedFileRoots : undefined
  const allowedFileRoots = Array.isArray(rawRoots)
    ? rawRoots.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
    : undefined
  return typeof ticket === 'string' &&
    ticket.length > 0 &&
    typeof replyId === 'string' &&
    replyId.length > 0
    ? {
        replyTicket: ticket,
        replyId,
        ...(allowedFileRoots?.length ? { allowedFileRoots } : {})
      }
    : null
}

/** Runs cloud `replyWithFiles`, switching to ticket-bound local `bots.lark.cliReply` on a Lark-woken turn. */
export async function replyWithFilesOrLark(
  client: HandlerContext['client'],
  cwd: string,
  sessionId: string,
  files: readonly LocalFile[],
  text: string | undefined,
  timeoutMs: number,
  replyOnCloud: () => Promise<
    RuntimeRpcSuccess<ActionResult & { place?: string; posts: number; unconfirmed?: true }>
  >
): Promise<
  RuntimeRpcSuccess<ActionResult & { place?: string; posts: number; unconfirmed?: true }>
> {
  try {
    return await replyOnCloud()
  } catch (error) {
    if (!(error instanceof RuntimeClientError) || error.code !== LARK_LOCAL_REPLY_REQUIRED) {
      throw error
    }
    const frozen = extractLarkReplyTicket(error.data)
    if (!frozen) {
      throw new RuntimeClientError(
        'lark_reply_failed',
        'Host did not provide a Feishu / Lark reply ticket; refusing to re-address the turn.'
      )
    }
    const preparedFiles = await prepareCliLarkFileInputs({
      client,
      cwd,
      rawPaths: files.map((file) => file.path),
      callerParams: { callerSessionId: sessionId },
      trustedRoots: frozen.allowedFileRoots,
      timeoutMs
    })
    const response = await client.call<ConnectorLarkResult<LarkCliReplyValue>>(
      'bots.lark.cliReply',
      {
        callerSessionId: sessionId,
        replyTicket: frozen.replyTicket,
        replyId: frozen.replyId,
        ...(text ? { text } : {}),
        ...(preparedFiles.length > 0 ? { files: preparedFiles } : {})
      },
      { timeoutMs }
    )
    if (!response.result.ok) {
      throw new RuntimeClientError('lark_reply_failed', response.result.error)
    }
    const { place, posts } = response.result.value
    return { ...response, result: { place, posts } }
  }
}
