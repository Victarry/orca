// Local zero-cloud file reply bridge for `orca bot reply --file` on Feishu/Lark-woken turns.
import { randomUUID } from 'node:crypto'
import type { ConnectorLarkResult } from '../../shared/connector-bot-lark-contract'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { HandlerContext } from '../dispatch/dispatch'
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

/** Runs cloud `replyWithFiles`, switching to local `bots.lark.cliReply` on a Lark-woken turn. */
export async function replyWithFilesOrLark(
  client: HandlerContext['client'],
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
    const response = await client.call<ConnectorLarkResult<LarkCliReplyValue>>(
      'bots.lark.cliReply',
      {
        callerSessionId: sessionId,
        replyId: randomUUID(),
        ...(text ? { text } : {}),
        filePaths: files.map((file) => file.path)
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
