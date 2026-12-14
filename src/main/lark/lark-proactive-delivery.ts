// Unified proactive Feishu/Lark outbound delivery (CLI send, bot reply, and Automation results).
import { parseLarkAutomationTarget } from '../../shared/automations/lark-results-target'
import type { Bot } from '../../shared/bot-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { prepareAnswerDelivery } from './lark-cards'
import type { LarkHostService } from './lark-host-service'
import {
  postLarkOutboundMessage,
  prepareOutboundFiles,
  toLarkLowLevelDestination,
  uploadAndPostOutboundFiles,
  type LarkOutboundUploadedFile
} from './lark-outbound-files'
import {
  assertLarkSessionActionAllowed,
  resolveAndGuardLarkDestination,
  type LarkSessionTurnReader
} from './lark-proactive-guard'
import {
  parseLarkTargetInput,
  resolveLarkAppAndClient,
  type LarkAppLookupHost,
  type ResolvedLarkDestination
} from './lark-proactive-target'
import type { LarkRestClient } from './lark-rest-client'
import { larkConnectorOn } from './lark-switch'

export { LARK_OUTBOUND_MAX_FILE_BYTES, type LarkOutboundUploadedFile } from './lark-outbound-files'
export { normalizeLarkEmoji, parseLarkMessageRef } from './lark-proactive-target'

export type LarkProactiveSendResult = {
  appId: string
  target: string
  receiveIdType: 'open_id' | 'chat_id' | 'reply'
  receiveId: string
  messageIds: string[]
  uploadedFiles: LarkOutboundUploadedFile[]
  truncatedToReplyMd?: boolean
}

export async function deliverLarkPayload(input: {
  client: Pick<LarkRestClient, 'sendMessage' | 'replyMessage' | 'uploadImage' | 'uploadFile'>
  appId: string
  botName: string
  destination: ResolvedLarkDestination
  text?: string
  filePaths?: readonly string[]
  mode?: 'card' | 'plain'
  title?: string
  replyTo?: string
  replyId?: string
}): Promise<LarkProactiveSendResult> {
  const trimmedText = input.text?.trim() ?? ''
  const filePaths = input.filePaths ?? []
  if (!trimmedText && filePaths.length === 0) {
    throw new Error('Provide text or at least one --file attachment to send.')
  }
  // Validate and read every file before posting anything so a bad path never half-sends.
  const files = await prepareOutboundFiles(filePaths)
  const dest = toLarkLowLevelDestination(input.destination, input.replyTo)
  const messageIds: string[] = []
  let truncatedToReplyMd = false

  if (trimmedText) {
    if (input.mode === 'plain') {
      const textBody = input.title ? `${input.title}\n\n${trimmedText}` : trimmedText
      const id = await postLarkOutboundMessage(
        input.client,
        dest,
        'text',
        { text: textBody },
        input.replyId ? `${input.replyId}:text` : undefined
      )
      if (id) {
        messageIds.push(id)
      }
    } else {
      const markdown = input.title ? `**${input.title}**\n\n${trimmedText}` : trimmedText
      const prepared = prepareAnswerDelivery({ markdown, footerText: input.botName })
      if (prepared.mode === 'card') {
        const id = await postLarkOutboundMessage(
          input.client,
          dest,
          'interactive',
          prepared.card,
          input.replyId ? `${input.replyId}:card` : undefined
        )
        if (id) {
          messageIds.push(id)
        }
      } else {
        truncatedToReplyMd = true
        const cardId = await postLarkOutboundMessage(
          input.client,
          dest,
          'interactive',
          prepared.summaryCard,
          input.replyId ? `${input.replyId}:card` : undefined
        )
        if (cardId) {
          messageIds.push(cardId)
        }
        const uploaded = await input.client.uploadFile({
          fileName: prepared.fileName,
          fileType: 'stream',
          bytes: prepared.fileBytes
        })
        if (!uploaded.fileKey) {
          throw new Error('Feishu / Lark file upload returned no file_key for reply.md.')
        }
        const fileMsgId = await postLarkOutboundMessage(
          input.client,
          dest,
          'file',
          { file_key: uploaded.fileKey },
          input.replyId ? `${input.replyId}:reply-md` : undefined
        )
        if (fileMsgId) {
          messageIds.push(fileMsgId)
        }
      }
    }
  }

  const uploadedFiles = await uploadAndPostOutboundFiles({
    client: input.client,
    files,
    replyId: input.replyId,
    post: (msgType, content, uuid) =>
      postLarkOutboundMessage(input.client, dest, msgType, content, uuid)
  })
  for (const uploaded of uploadedFiles) {
    if (uploaded.messageId) {
      messageIds.push(uploaded.messageId)
    }
  }

  return {
    appId: input.appId,
    target: input.destination.label,
    receiveIdType: input.replyTo ? 'reply' : input.destination.receiveIdType,
    receiveId: input.replyTo ?? input.destination.receiveId,
    messageIds,
    uploadedFiles,
    ...(truncatedToReplyMd ? { truncatedToReplyMd: true } : {})
  }
}

export type LarkProactiveSendInput = {
  host: LarkAppLookupHost & Pick<LarkHostService, 'stateStore'>
  bot: Pick<Bot, 'id' | 'name' | 'members'>
  target: string
  appId?: string
  text?: string
  filePaths?: readonly string[]
  mode?: 'card' | 'plain'
  replyTo?: string
  title?: string
  replyId?: string
  callerSessionId?: string
  enforceWhitelist?: boolean
} & (
  | { runtime?: OrcaRuntimeService; readTurn?: undefined }
  | { runtime: Pick<OrcaRuntimeService, 'lookAround'>; readTurn: LarkSessionTurnReader }
)

export async function deliverLarkProactive(
  input: LarkProactiveSendInput
): Promise<LarkProactiveSendResult> {
  const sessionContext =
    input.callerSessionId && input.runtime
      ? await assertLarkSessionActionAllowed(
          input.readTurn !== undefined
            ? {
                runtime: input.runtime,
                callerSessionId: input.callerSessionId,
                verb: 'write',
                readTurn: input.readTurn
              }
            : {
                runtime: input.runtime,
                callerSessionId: input.callerSessionId,
                verb: 'write'
              }
        )
      : undefined
  const parsedTarget = parseLarkTargetInput(input.target, input.appId)
  const { app, client } = await resolveLarkAppAndClient(input.host, input.bot, parsedTarget.appId)
  const destination = await resolveAndGuardLarkDestination({
    bot: input.bot,
    app,
    client,
    stateStore: input.host.stateStore,
    target: parsedTarget,
    enforceWhitelist: input.enforceWhitelist ?? Boolean(input.callerSessionId),
    sessionContext
  })
  return deliverLarkPayload({
    client,
    appId: app.appId,
    botName: input.bot.name,
    destination,
    text: input.text,
    filePaths: input.filePaths,
    mode: input.mode ?? 'card',
    title: input.title,
    replyTo: input.replyTo,
    replyId: input.replyId
  })
}

export async function deliverAutomationToLark(
  runtime: Pick<OrcaRuntimeService, 'larkHost' | 'ensureLarkHost'>,
  bot: Pick<Bot, 'id' | 'name' | 'members'>,
  targetRaw: string,
  text: string,
  automationName?: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!larkConnectorOn()) {
    return { ok: false, error: 'Feishu / Lark connector is disabled on this host.' }
  }
  const ensured = await runtime.ensureLarkHost?.().catch(() => null)
  const host = ensured ?? runtime.larkHost
  if (!host) {
    return { ok: false, error: 'Feishu / Lark connector host is not ready.' }
  }
  const parsed = parseLarkAutomationTarget(targetRaw)
  if (!parsed) {
    return {
      ok: false,
      error: `Invalid Feishu / Lark automation target "${targetRaw}". Use lark:owner, lark:<chatId>, lark:<appId>:owner, or lark:<appId>:<chatId>.`
    }
  }
  try {
    await deliverLarkProactive({
      host,
      bot,
      target: parsed.target,
      appId: parsed.appId,
      text,
      mode: 'card',
      title: automationName,
      enforceWhitelist: false
    })
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Failed to deliver result to Feishu / Lark.'
    }
  }
}
